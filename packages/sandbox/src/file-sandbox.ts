import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { FatalError } from '@h1bot/contracts'
import type {
  BotId,
  SandboxEgressPolicy,
  SandboxInfo,
  SandboxPort,
  SandboxSnapshot,
  SandboxSpec,
  SandboxState,
} from '@h1bot/contracts'
import { BoundedWorkspace, SafetyError, isSafetyError } from '@h1bot/safety'
import type { SandboxRecord, SandboxStore, SnapshotRecord } from './sqlite-store.js'

export type SandboxErrorCode =
  | 'sandbox_not_found'
  | 'sandbox_invalid_name'
  | 'sandbox_destroyed'
  | 'sandbox_egress_denied'
  | 'sandbox_snapshot_denied'
  | 'sandbox_unavailable'

/** Typed refusal. Messages are safe to surface in diagnostics (no paths leaked as secrets). */
export class SandboxError extends FatalError {
  readonly sandboxCode: SandboxErrorCode

  constructor(code: SandboxErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'SandboxError'
    this.sandboxCode = code
  }
}

/** The only egress mode this package implements. */
export const HARNESS_PROXY_EGRESS: SandboxEgressPolicy = Object.freeze({
  mode: 'harness-proxy',
  allowedHosts: Object.freeze([]),
})

const FOLDER_NAME_MAX = 128
const SNAPSHOT_DIR = '.snapshots'
const DEFAULT_MAX_ENTRIES = 5000
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_DEPTH = 32

export interface FileSandboxOptions {
  readonly store: SandboxStore
  readonly now?: () => number
  /** Total entries (files + folders) a snapshot may walk. */
  readonly maxSnapshotEntries?: number
  /** Total bytes a snapshot may copy. */
  readonly maxSnapshotBytes?: number
  readonly maxSnapshotFileBytes?: number
  readonly maxDepth?: number
}

interface TreeTotals {
  readonly files: number
  readonly bytes: number
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR')
  )
}

function folderNameIssue(name: string): string | null {
  if (typeof name !== 'string' || name.length === 0) return 'A sandbox folder name must not be empty.'
  if (name.length > FOLDER_NAME_MAX) return 'That sandbox folder name is too long.'
  if (name === '.' || name === '..') return 'That sandbox folder name is reserved.'
  if (name.includes('..')) return 'A sandbox folder name must not contain "..".'
  if (name.includes('/') || name.includes('\\')) return 'A sandbox folder name must not contain a path separator.'
  if (name.startsWith('.')) return 'A sandbox folder name must not start with a dot.'
  if (name !== name.trim() || name.endsWith('.')) return 'That sandbox folder name is ambiguous.'
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return 'A sandbox folder name must not contain control characters.'
  }
  if (/[<>:"|?*]/.test(name)) return 'That sandbox folder name contains a character Windows forbids.'
  return null
}

/** Stable, path-safe folder name for a bot: readable slug plus a digest. */
export function defaultSandboxFolderName(botId: BotId): string {
  const slug = String(botId)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  const digest = createHash('sha256').update(String(botId)).digest('hex').slice(0, 10)
  return `bot-${slug === '' ? 'anonymous' : slug}-${digest}`
}

/** Deterministic id: the same bot under the same root always maps to one sandbox. */
export function sandboxIdFor(rootDir: string, botId: BotId): string {
  const digest = createHash('sha256').update(`${rootDir}\u0000${String(botId)}`).digest('hex')
  return `sbx_${digest.slice(0, 24)}`
}

function normalizeEgress(policy: SandboxEgressPolicy | undefined): SandboxEgressPolicy {
  if (policy === undefined) return HARNESS_PROXY_EGRESS
  const candidate = policy as { mode?: unknown; allowedHosts?: unknown }
  if (candidate.mode !== 'harness-proxy') {
    throw new SandboxError(
      'sandbox_egress_denied',
      'Only the harness proxy egress mode exists; the sandbox exposes no raw network path.',
    )
  }
  if (!Array.isArray(candidate.allowedHosts)) {
    throw new SandboxError('sandbox_egress_denied', 'Allowed hosts must be a list.')
  }
  const hosts: string[] = []
  for (const raw of candidate.allowedHosts) {
    if (typeof raw !== 'string') {
      throw new SandboxError('sandbox_egress_denied', 'Allowed hosts must be strings.')
    }
    const host = raw.trim().toLowerCase()
    if (host === '') throw new SandboxError('sandbox_egress_denied', 'An allowed host must not be empty.')
    if (/[\s/@\\]/.test(host)) {
      throw new SandboxError('sandbox_egress_denied', 'That allowed host is not a host name.')
    }
    if (!hosts.includes(host)) hosts.push(host)
  }
  return Object.freeze({ mode: 'harness-proxy', allowedHosts: Object.freeze(hosts) })
}

function infoOf(record: SandboxRecord): SandboxInfo {
  return Object.freeze({
    id: record.id,
    botId: record.botId,
    workspaceDir: record.workspaceDir,
    state: record.state,
    createdAt: record.createdAt,
    egress: record.egress,
  })
}

/**
 * Filesystem-backed per-bot workspace (HX6). Containers and VMs are a later
 * backend behind `SandboxPort`; this backend provides a bounded directory, a
 * durable record, snapshots and a harness-proxy-only egress policy.
 */
export class FileSandbox implements SandboxPort {
  private readonly store: SandboxStore
  private readonly now: () => number
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly maxFileBytes: number
  private readonly maxDepth: number

  constructor(options: FileSandboxOptions) {
    this.store = options.store
    this.now = options.now ?? Date.now
    this.maxEntries = options.maxSnapshotEntries ?? DEFAULT_MAX_ENTRIES
    this.maxBytes = options.maxSnapshotBytes ?? DEFAULT_MAX_BYTES
    this.maxFileBytes = options.maxSnapshotFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  }

  async create(spec: SandboxSpec): Promise<SandboxInfo> {
    // Normalising the root here refuses relative paths, UNC/device roots and
    // filesystem roots before any directory is touched.
    const workspace = this.boundedWorkspace(spec.rootDir)
    const rootDir = workspace.root
    const name = spec.name ?? defaultSandboxFolderName(spec.botId)
    const issue = folderNameIssue(name)
    if (issue !== null) throw new SandboxError('sandbox_invalid_name', issue, { name })
    const workspaceDir = this.singleChild(workspace, name)
    const id = sandboxIdFor(rootDir, spec.botId)
    const existing = await this.store.getSandbox(id)
    const egress = normalizeEgress(spec.egress ?? existing?.egress)

    try {
      await workspace.mkdir(workspace.relative(workspaceDir), { recursive: true })
    } catch (error) {
      throw this.asSandboxError(error, 'sandbox_unavailable', 'The sandbox folder could not be created.')
    }

    const record: SandboxRecord = Object.freeze({
      id,
      botId: spec.botId,
      rootDir,
      workspaceDir,
      state: 'ready',
      createdAt: existing?.createdAt ?? this.now(),
      egress,
    })
    await this.store.saveSandbox(record)
    return infoOf(record)
  }

  async use(sandboxId: string): Promise<SandboxInfo> {
    const record = await this.requireRecord(sandboxId)
    if (record.state === 'destroyed') return infoOf(record)
    const workspace = this.workspaceFor(record)
    const relative = workspace.relative(record.workspaceDir)
    try {
      await workspace.mkdir(relative, { recursive: true })
    } catch (error) {
      throw this.asSandboxError(error, 'sandbox_unavailable', 'The sandbox folder could not be restored.')
    }
    const ready: SandboxRecord = Object.freeze({ ...record, state: 'ready' })
    await this.store.saveSandbox(ready)
    return infoOf(ready)
  }

  async get(sandboxId: string): Promise<SandboxInfo | null> {
    const record = await this.store.getSandbox(sandboxId)
    return record === null ? null : infoOf(record)
  }

  async list(botId?: BotId): Promise<readonly SandboxInfo[]> {
    const records = await this.store.listSandboxes(botId)
    return records.map(infoOf)
  }

  async snapshot(sandboxId: string, label?: string): Promise<SandboxSnapshot> {
    const record = await this.requireRecord(sandboxId)
    if (record.state === 'destroyed') {
      throw new SandboxError('sandbox_destroyed', 'That sandbox was destroyed; it cannot be snapshotted.')
    }
    const snapshotId = `snp_${randomUUID().replace(/-/g, '')}`
    const destRel = `${SNAPSHOT_DIR}/${record.id}/${snapshotId}`
    let totals: TreeTotals
    let destDir: string
    try {
      const workspace = this.workspaceFor(record)
      const sourceRel = workspace.relative(record.workspaceDir)
      if (sourceRel === '.') {
        throw new SandboxError('sandbox_snapshot_denied', 'The sandbox folder itself is not a snapshot source.')
      }
      if (record.workspaceDir !== workspace.resolve(sourceRel)) {
        throw new SandboxError('sandbox_snapshot_denied', 'That snapshot source does not match the sandbox record.')
      }
      const stat = await workspace.stat(sourceRel)
      if (stat.type !== 'directory') {
        throw new SandboxError('sandbox_unavailable', 'The sandbox folder is missing.')
      }
      await workspace.mkdir(destRel, { recursive: true })
      destDir = workspace.resolve(destRel)
      totals = await this.copyTree(workspace, sourceRel, destRel)
    } catch (error) {
      throw this.asSandboxError(error, 'sandbox_snapshot_denied', 'That snapshot source is not inside the sandbox root.')
    }

    const snapshot: SnapshotRecord = Object.freeze({
      id: snapshotId,
      sandboxId: record.id,
      botId: record.botId,
      ...(label === undefined ? {} : { label }),
      dir: destDir,
      files: totals.files,
      bytes: totals.bytes,
      createdAt: this.now(),
    })
    await this.store.saveSnapshot(snapshot)
    await this.store.saveSandbox(Object.freeze({ ...record, state: 'snapshotted' }))
    return Object.freeze({
      id: snapshot.id,
      sandboxId: record.id,
      dir: snapshot.dir,
      createdAt: snapshot.createdAt,
      files: snapshot.files,
      bytes: snapshot.bytes,
    })
  }

  async persist(sandboxId: string): Promise<SandboxInfo> {
    return this.use(sandboxId)
  }

  async destroy(sandboxId: string): Promise<void> {
    const record = await this.requireRecord(sandboxId)
    if (record.state === 'destroyed') return
    const workspace = this.workspaceFor(record)
    try {
      await workspace.remove(workspace.relative(record.workspaceDir), { recursive: true })
    } catch (error) {
      if (!isNotFound(error)) {
        throw this.asSandboxError(error, 'sandbox_unavailable', 'The sandbox folder could not be removed.')
      }
    }
    // The record survives so `get` can still answer with `destroyed`.
    await this.store.saveSandbox(Object.freeze({ ...record, state: 'destroyed' }))
  }

  /** Bounded walk + copy. Symlinks are never followed, so loops cannot hang. */
  private async copyTree(
    workspace: BoundedWorkspace,
    sourceRel: string,
    destRel: string,
  ): Promise<TreeTotals> {
    const pending: Array<{ readonly rel: string; readonly depth: number }> = [
      { rel: sourceRel, depth: 0 },
    ]
    const files: string[] = []
    let bytes = 0
    while (pending.length > 0) {
      const current = pending.pop()
      if (current === undefined) break
      if (current.depth > this.maxDepth) {
        throw new SandboxError('sandbox_snapshot_denied', 'That sandbox folder is nested too deeply.')
      }
      const listing = await workspace.listDir(current.rel)
      if (listing.truncated) {
        throw new SandboxError('sandbox_snapshot_denied', 'That sandbox folder has too many entries.')
      }
      for (const entry of listing.entries) {
        const childRel = current.rel === '.' ? entry.name : `${current.rel}/${entry.name}`
        if (entry.type === 'symlink' || entry.type === 'other') continue
        if (entry.type === 'directory') {
          if (current.depth + 1 > this.maxDepth) {
            throw new SandboxError('sandbox_snapshot_denied', 'That sandbox folder is nested too deeply.')
          }
          pending.push({ rel: childRel, depth: current.depth + 1 })
          continue
        }
        bytes += entry.size
        files.push(childRel)
        if (files.length > this.maxEntries || bytes > this.maxBytes) {
          throw new SandboxError('sandbox_snapshot_denied', 'That sandbox folder is too large to snapshot.')
        }
      }
    }

    let copied = 0
    for (const fileRel of files) {
      const read = await workspace.readFile(fileRel, { encoding: 'base64' })
      const suffix = fileRel.slice(sourceRel.length)
      await workspace.writeFile(`${destRel}${suffix}`, read.content, {
        encoding: 'base64',
        createParents: true,
      })
      copied += read.bytes
    }
    return Object.freeze({ files: files.length, bytes: copied })
  }

  private boundedWorkspace(rootDir: string, options: { readOnly?: boolean } = {}): BoundedWorkspace {
    return new BoundedWorkspace({
      root: rootDir,
      readOnly: options.readOnly === true,
      maxReadBytes: this.maxFileBytes,
      maxWriteBytes: this.maxFileBytes,
      maxDepth: this.maxDepth,
    })
  }

  private workspaceFor(record: SandboxRecord): BoundedWorkspace {
    if (record.rootDir === '') {
      throw new SandboxError('sandbox_unavailable', 'That sandbox record has no root folder.')
    }
    const workspace = this.boundedWorkspace(record.rootDir)
    // Lexical + real-path proof that the recorded workspace is still inside
    // its root. A traversed or symlinked record fails instead of normalising.
    workspace.resolve(record.workspaceDir, { allowRoot: false })
    return workspace
  }

  private singleChild(workspace: BoundedWorkspace, name: string): string {
    const resolved = workspace.resolve(name, { allowRoot: false })
    if (path.dirname(resolved) !== workspace.root) {
      throw new SandboxError('sandbox_invalid_name', 'A sandbox folder must be a direct child of its root.')
    }
    if (path.basename(resolved) !== name) {
      throw new SandboxError('sandbox_invalid_name', 'That sandbox folder name is ambiguous.')
    }
    return resolved
  }

  private async requireRecord(sandboxId: string): Promise<SandboxRecord> {
    const record = await this.store.getSandbox(sandboxId)
    if (record === null) {
      throw new SandboxError('sandbox_not_found', 'That sandbox does not exist.', { sandboxId })
    }
    return record
  }

  private asSandboxError(error: unknown, code: SandboxErrorCode, message: string): SandboxError {
    if (error instanceof SandboxError) return error
    const reason = error instanceof SafetyError ? error.safetyCode : 'unexpected'
    return new SandboxError(code, message, { reason })
  }
}
