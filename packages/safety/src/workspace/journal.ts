import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { SafetyError, isSafetyError } from '../errors.js'
import type { BoundedWorkspace, StatResult } from './bounded-workspace.js'

export interface SnapshotEntry {
  readonly path: string
  readonly relativePath: string
  /** False when the path did not exist before the change (revert deletes it). */
  readonly existed: boolean
  /** Directories are recorded so an emptied folder can be recreated. */
  readonly kind: 'file' | 'directory' | 'unknown'
  readonly contentBase64?: string
  readonly bytes: number
}

export interface WorkspaceSnapshot {
  readonly id: string
  readonly workspaceDir: string
  readonly createdAt: number
  readonly entries: readonly SnapshotEntry[]
  readonly bytes: number
}

export interface RevertFailure {
  readonly path: string
  readonly code: string
}

export interface RevertResult {
  readonly snapshotId: string
  readonly restored: number
  readonly deleted: number
  readonly failures: readonly RevertFailure[]
  readonly ok: boolean
}

export interface WorkspaceSnapshotStore {
  save(snapshot: WorkspaceSnapshot): void
  get(id: string): WorkspaceSnapshot | undefined
  list(): readonly WorkspaceSnapshot[]
  delete(id: string): void
}

export class InMemorySnapshotStore implements WorkspaceSnapshotStore {
  private readonly snapshots = new Map<string, WorkspaceSnapshot>()

  save(snapshot: WorkspaceSnapshot): void {
    this.snapshots.set(snapshot.id, snapshot)
  }

  get(id: string): WorkspaceSnapshot | undefined {
    return this.snapshots.get(id)
  }

  list(): readonly WorkspaceSnapshot[] {
    return [...this.snapshots.values()].toSorted((a, b) => a.createdAt - b.createdAt)
  }

  delete(id: string): void {
    this.snapshots.delete(id)
  }
}

export interface WorkspaceJournalOptions {
  readonly workspace: BoundedWorkspace
  readonly store?: WorkspaceSnapshotStore
  readonly now?: () => number
  readonly maxFiles?: number
  readonly maxFileBytes?: number
  readonly maxTotalBytes?: number
  readonly maxSnapshots?: number
  readonly maxDepth?: number
}

function depthOf(relativePath: string): number {
  return relativePath === '.' ? 0 : relativePath.split('/').length
}

/**
 * Workspace side of R10: capture the files a step is about to change and put
 * them back on request. Checkpoint ids, checkpoint rules and task wiring belong
 * to S4; this class only knows how to snapshot and revert safely inside the
 * bounded workspace.
 *
 * Directories are walked (bounded) so a recursive delete can be undone, and
 * links are never followed: a link is snapshotted as nothing and reverted by
 * deleting it, never by writing through it.
 */
export class WorkspaceJournal {
  readonly workspace: BoundedWorkspace
  private readonly store: WorkspaceSnapshotStore
  private readonly now: () => number
  private readonly maxFiles: number
  private readonly maxFileBytes: number
  private readonly maxTotalBytes: number
  private readonly maxSnapshots: number
  private readonly maxDepth: number

  constructor(options: WorkspaceJournalOptions) {
    this.workspace = options.workspace
    this.store = options.store ?? new InMemorySnapshotStore()
    this.now = options.now ?? (() => Date.now())
    this.maxFiles = options.maxFiles ?? 500
    this.maxFileBytes = options.maxFileBytes ?? 2 * 1024 * 1024
    this.maxTotalBytes = options.maxTotalBytes ?? 16 * 1024 * 1024
    this.maxSnapshots = options.maxSnapshots ?? 50
    this.maxDepth = options.maxDepth ?? 16
  }

  async snapshot(paths: readonly string[]): Promise<WorkspaceSnapshot> {
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new SafetyError('invalid_tool_input', 'A snapshot needs at least one file path.')
    }
    const entries: SnapshotEntry[] = []
    const seen = new Set<string>()
    const budget = { bytes: 0, files: 0 }
    for (const candidate of paths) {
      const target = this.workspace.resolve(candidate)
      await this.capture(target, entries, seen, budget, 0)
    }
    const snapshot: WorkspaceSnapshot = Object.freeze({
      id: `snap_${randomUUID()}`,
      workspaceDir: this.workspace.root,
      createdAt: this.now(),
      entries: Object.freeze(entries),
      bytes: budget.bytes,
    })
    this.store.save(snapshot)
    this.prune()
    return snapshot
  }

  async revert(id: string): Promise<RevertResult> {
    const snapshot = this.store.get(id)
    if (!snapshot) {
      throw new SafetyError('path_not_found', 'That saved progress snapshot does not exist.')
    }
    let restored = 0
    let deleted = 0
    const failures: RevertFailure[] = []

    // Pass 1: recreate what existed (parent folders first, then files).
    for (const entry of snapshot.entries) {
      if (!entry.existed) continue
      try {
        if (entry.kind === 'directory') {
          await this.workspace.mkdir(entry.path, { recursive: true })
          continue
        }
        if (entry.kind === 'file') {
          await this.workspace.ensureDirectory(path.dirname(entry.path))
          await this.workspace.writeFile(entry.path, entry.contentBase64 ?? '', {
            encoding: 'base64',
            overwrite: true,
          })
          restored += 1
        }
      } catch (error) {
        failures.push(this.failure(entry, error))
      }
    }

    // Pass 2: remove what did not exist. Deepest first so folders empty out.
    const created = snapshot.entries
      .filter((entry) => !entry.existed)
      .toSorted((a, b) => depthOf(b.relativePath) - depthOf(a.relativePath))
    for (const entry of created) {
      try {
        const result = await this.workspace.remove(entry.path, { recursive: true })
        if (result.removed) deleted += 1
      } catch (error) {
        failures.push(this.failure(entry, error))
      }
    }

    return Object.freeze({
      snapshotId: snapshot.id,
      restored,
      deleted,
      failures: Object.freeze(failures),
      ok: failures.length === 0,
    })
  }

  get(id: string): WorkspaceSnapshot | undefined {
    return this.store.get(id)
  }

  list(): readonly WorkspaceSnapshot[] {
    return this.store.list()
  }

  delete(id: string): void {
    this.store.delete(id)
  }

  private failure(entry: SnapshotEntry, error: unknown): RevertFailure {
    return Object.freeze({
      path: entry.relativePath,
      code: isSafetyError(error) ? error.safetyCode : 'io_error',
    })
  }

  private async capture(
    target: string,
    entries: SnapshotEntry[],
    seen: Set<string>,
    budget: { bytes: number; files: number },
    depth: number,
  ): Promise<void> {
    if (seen.has(target)) return
    seen.add(target)
    const relativePath = this.workspace.relative(target)

    let stats: StatResult
    try {
      stats = await this.workspace.stat(target)
    } catch (error) {
      if (isSafetyError(error) && error.safetyCode === 'path_not_found') {
        entries.push(
          Object.freeze({ path: target, relativePath, existed: false, kind: 'unknown', bytes: 0 }),
        )
        return
      }
      throw error
    }

    if (stats.type === 'directory') {
      if (depth > this.maxDepth) {
        throw new SafetyError('tree_too_large', 'That folder is nested too deeply to snapshot safely.')
      }
      entries.push(
        Object.freeze({ path: target, relativePath, existed: true, kind: 'directory', bytes: 0 }),
      )
      const listing = await this.workspace.listDir(target)
      for (const child of listing.entries) {
        if (child.type === 'symlink') continue
        await this.capture(
          this.workspace.resolve(path.join(target, child.name)),
          entries,
          seen,
          budget,
          depth + 1,
        )
      }
      return
    }

    if (stats.type !== 'file') {
      // A link or device: nothing to restore, and following it is forbidden.
      entries.push(
        Object.freeze({ path: target, relativePath, existed: true, kind: 'unknown', bytes: 0 }),
      )
      return
    }

    budget.files += 1
    if (budget.files > this.maxFiles) {
      throw new SafetyError('file_too_large', 'That change touches too many files to snapshot safely.')
    }
    if (stats.size > this.maxFileBytes) {
      throw new SafetyError('file_too_large', 'A file is too large to snapshot safely.')
    }
    const file = await this.workspace.readFile(target, { encoding: 'base64' })
    budget.bytes += file.bytes
    if (budget.bytes > this.maxTotalBytes) {
      throw new SafetyError('file_too_large', 'That change is too large to snapshot safely.')
    }
    entries.push(
      Object.freeze({
        path: target,
        relativePath,
        existed: true,
        kind: 'file',
        contentBase64: file.content,
        bytes: file.bytes,
      }),
    )
  }

  private prune(): void {
    const all = [...this.store.list()].toSorted((a, b) => b.createdAt - a.createdAt)
    for (const extra of all.slice(this.maxSnapshots)) {
      this.store.delete(extra.id)
    }
  }
}
