import { promises as fs } from 'node:fs'
import path from 'node:path'
import { SafetyError } from '../errors.js'
import type { PlatformName } from '../types.js'
import {
  hostPlatform,
  isWithinPath,
  normalizeWorkspaceRoot,
  relativeToWorkspace,
  resolveWorkspacePath,
} from './paths.js'

export interface StatsLike {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
  readonly size: number
  readonly mtimeMs: number
}

/** Injectable filesystem so adversarial symlink tests run everywhere. */
export interface WorkspaceFs {
  realpath(target: string): Promise<string>
  lstat(target: string): Promise<StatsLike>
  stat(target: string): Promise<StatsLike>
  readFile(target: string): Promise<Buffer>
  writeFile(target: string, data: Uint8Array): Promise<void>
  mkdir(target: string, options: { recursive: boolean }): Promise<void>
  readdir(target: string): Promise<string[]>
  unlink(target: string): Promise<void>
  rmdir(target: string): Promise<void>
  rename(from: string, to: string): Promise<void>
}

export const nodeWorkspaceFs: WorkspaceFs = {
  realpath: (target) => fs.realpath(target),
  lstat: (target) => fs.lstat(target),
  stat: (target) => fs.stat(target),
  readFile: (target) => fs.readFile(target),
  writeFile: (target, data) => fs.writeFile(target, data),
  mkdir: async (target, options) => {
    await fs.mkdir(target, { recursive: options.recursive })
  },
  readdir: (target) => fs.readdir(target),
  unlink: (target) => fs.unlink(target),
  rmdir: (target) => fs.rmdir(target),
  rename: (from, to) => fs.rename(from, to),
}

export type FileEncoding = 'utf8' | 'base64'
export type EntryType = 'file' | 'directory' | 'symlink' | 'other'

export interface DirectoryEntry {
  readonly name: string
  readonly type: EntryType
  readonly size: number
  readonly mtimeMs: number
  /** False when a symlink points outside the workspace; its content is off-limits. */
  readonly targetInside: boolean
}

export interface ReadResult {
  readonly path: string
  readonly relativePath: string
  readonly content: string
  readonly bytes: number
  readonly encoding: FileEncoding
}

export interface WriteResult {
  readonly path: string
  readonly relativePath: string
  readonly bytes: number
  readonly created: boolean
}

export interface StatResult {
  readonly path: string
  readonly relativePath: string
  readonly type: EntryType
  readonly size: number
  readonly mtimeMs: number
}

export interface RemoveResult {
  readonly path: string
  readonly relativePath: string
  readonly existed: boolean
  readonly removed: boolean
  readonly type?: EntryType
}

export interface ListResult {
  readonly path: string
  readonly relativePath: string
  readonly entries: readonly DirectoryEntry[]
  readonly truncated: boolean
}

export interface BoundedWorkspaceOptions {
  readonly root: string
  readonly platform?: PlatformName | string
  readonly fs?: WorkspaceFs
  readonly maxReadBytes?: number
  readonly maxWriteBytes?: number
  readonly maxListEntries?: number
  readonly maxTreeEntries?: number
  readonly maxDepth?: number
  readonly readOnly?: boolean
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR')
  )
}

function mapFsError(error: unknown, label: string): SafetyError {
  if (error instanceof SafetyError) return error
  const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined
  switch (code) {
    case 'ENOENT':
      return new SafetyError('path_not_found', 'That file or folder does not exist.', { path: label })
    case 'ENOTDIR':
      return new SafetyError('not_a_directory', 'That path is not a folder.', { path: label })
    case 'EISDIR':
      return new SafetyError('not_a_file', 'That path is a folder, not a file.', { path: label })
    case 'ENOTEMPTY':
      return new SafetyError('io_error', 'That folder is not empty.', { path: label })
    case 'EACCES':
    case 'EPERM':
      return new SafetyError('io_error', 'You do not have permission to change that path.', { path: label })
    default:
      return new SafetyError('io_error', 'The file operation failed.', { path: label })
  }
}

/**
 * A workspace that only accepts paths inside one folder (checklist P3). Lexical
 * checks run first, then the deepest existing ancestor is resolved with
 * `realpath` so symlinks and Windows junctions cannot point outside the root.
 */
export class BoundedWorkspace {
  readonly root: string
  private readonly platform: string
  private readonly fs: WorkspaceFs
  private readonly maxReadBytes: number
  private readonly maxWriteBytes: number
  private readonly maxListEntries: number
  private readonly maxTreeEntries: number
  private readonly maxDepth: number
  private readonly readOnly: boolean
  private realRootCache: string | null = null

  constructor(options: BoundedWorkspaceOptions) {
    this.platform = hostPlatform(options.platform)
    this.root = normalizeWorkspaceRoot(options.root, { platform: this.platform })
    this.fs = options.fs ?? nodeWorkspaceFs
    this.maxReadBytes = options.maxReadBytes ?? 8 * 1024 * 1024
    this.maxWriteBytes = options.maxWriteBytes ?? 4 * 1024 * 1024
    this.maxListEntries = options.maxListEntries ?? 1000
    this.maxTreeEntries = options.maxTreeEntries ?? 5000
    this.maxDepth = options.maxDepth ?? 32
    this.readOnly = options.readOnly === true
  }

  /** Lexical resolution; callers that touch disk must also pass `assertRealInside`. */
  resolve(candidate: string, options: { allowRoot?: boolean } = {}): string {
    return resolveWorkspacePath(this.root, candidate, {
      platform: this.platform,
      allowRoot: options.allowRoot ?? true,
    })
  }

  resolveForWrite(candidate: string): string {
    return this.resolve(candidate, { allowRoot: false })
  }

  relative(target: string): string {
    return relativeToWorkspace(this.root, target, this.platform) ?? '.'
  }

  /** Real-path proof that `target` (or its deepest existing ancestor) is inside. */
  async assertRealInside(target: string): Promise<void> {
    const realRoot = await this.realRoot()
    const existing = await this.deepestExisting(target)
    let realExisting: string
    try {
      realExisting = await this.fs.realpath(existing)
    } catch (error) {
      throw mapFsError(error, this.relative(existing))
    }
    if (!isWithinPath(realRoot, realExisting, this.platform)) {
      throw new SafetyError(
        'workspace_symlink_escape',
        'That path resolves outside the workspace folder.',
        { path: this.relative(target) },
      )
    }
    const exact = await this.lstatOptional(target)
    if (exact?.isSymbolicLink()) {
      let realTarget: string
      try {
        realTarget = await this.fs.realpath(target)
      } catch (error) {
        throw mapFsError(error, this.relative(target))
      }
      if (!isWithinPath(realRoot, realTarget, this.platform)) {
        throw new SafetyError(
          'workspace_symlink_escape',
          'That link points outside the workspace folder.',
          { path: this.relative(target) },
        )
      }
    }
  }

  async readFile(
    candidate: string,
    options: { encoding?: FileEncoding } = {},
  ): Promise<ReadResult> {
    const target = this.resolve(candidate)
    await this.assertRealInside(target)
    const stats = await this.statOptional(target)
    if (!stats) throw new SafetyError('path_not_found', 'That file does not exist.')
    if (!stats.isFile()) throw new SafetyError('not_a_file', 'That path is a folder, not a file.')
    if (stats.size > this.maxReadBytes) {
      throw new SafetyError('file_too_large', 'That file is too large to read safely.')
    }
    const buffer = await this.readBuffer(target)
    const encoding = options.encoding ?? 'utf8'
    return Object.freeze({
      path: target,
      relativePath: this.relative(target),
      content: buffer.toString(encoding),
      bytes: buffer.byteLength,
      encoding,
    })
  }

  async writeFile(
    candidate: string,
    content: string,
    options: { encoding?: FileEncoding; overwrite?: boolean; createParents?: boolean } = {},
  ): Promise<WriteResult> {
    if (this.readOnly) {
      throw new SafetyError('workspace_read_only', 'This workspace is read-only.')
    }
    if (typeof content !== 'string') {
      throw new SafetyError('invalid_tool_input', 'File content must be a string.')
    }
    const target = this.resolveForWrite(candidate)
    await this.assertRealInside(target)
    const parent = path.dirname(target)
    if (options.createParents === true) {
      await this.ensureDirectory(parent)
    } else {
      const parentStats = await this.statOptional(parent)
      if (!parentStats) throw new SafetyError('path_not_found', 'The parent folder does not exist.')
      if (!parentStats.isDirectory()) {
        throw new SafetyError('not_a_directory', 'The parent path is not a folder.')
      }
    }
    const existing = await this.lstatOptional(target)
    if (existing) {
      if (existing.isSymbolicLink()) {
        throw new SafetyError(
          'workspace_symlink_denied',
          'Writing through a link is not allowed. Write to the real file instead.',
        )
      }
      if (existing.isDirectory()) {
        throw new SafetyError('not_a_file', 'That path is a folder, not a file.')
      }
      if (options.overwrite === false) {
        throw new SafetyError('path_exists', 'That file already exists.')
      }
    }
    const encoding = options.encoding ?? 'utf8'
    const data = Buffer.from(content, encoding)
    if (data.byteLength > this.maxWriteBytes) {
      throw new SafetyError('file_too_large', 'That content is too large to write safely.')
    }
    try {
      await this.fs.writeFile(target, data)
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
    return Object.freeze({
      path: target,
      relativePath: this.relative(target),
      bytes: data.byteLength,
      created: !existing,
    })
  }

  async listDir(candidate = '.'): Promise<ListResult> {
    const target = this.resolve(candidate)
    await this.assertRealInside(target)
    const stats = await this.statOptional(target)
    if (!stats) throw new SafetyError('path_not_found', 'That folder does not exist.')
    if (!stats.isDirectory()) throw new SafetyError('not_a_directory', 'That path is not a folder.')
    let names: string[]
    try {
      names = await this.fs.readdir(target)
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
    const sorted = [...names].toSorted((a, b) => a.localeCompare(b))
    const limited = sorted.slice(0, this.maxListEntries)
    const realRoot = await this.realRoot()
    const entries: DirectoryEntry[] = []
    for (const name of limited) {
      const child = path.join(target, name)
      const childStats = await this.lstatOptional(child)
      if (!childStats) continue
      let targetInside = true
      if (childStats.isSymbolicLink()) {
        try {
          const real = await this.fs.realpath(child)
          targetInside = isWithinPath(realRoot, real, this.platform)
        } catch {
          targetInside = false
        }
      }
      entries.push(
        Object.freeze({
          name,
          type: this.entryType(childStats),
          size: childStats.size,
          mtimeMs: childStats.mtimeMs,
          targetInside,
        }),
      )
    }
    return Object.freeze({
      path: target,
      relativePath: this.relative(target),
      entries: Object.freeze(entries),
      truncated: sorted.length > limited.length,
    })
  }

  async stat(candidate: string): Promise<StatResult> {
    const target = this.resolve(candidate)
    await this.assertRealInside(target)
    const stats = await this.lstatOptional(target)
    if (!stats) throw new SafetyError('path_not_found', 'That file or folder does not exist.')
    return Object.freeze({
      path: target,
      relativePath: this.relative(target),
      type: this.entryType(stats),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    })
  }

  async exists(candidate: string): Promise<boolean> {
    const target = this.resolve(candidate)
    await this.assertRealInside(target)
    return (await this.lstatOptional(target)) !== null
  }

  async mkdir(candidate: string, options: { recursive?: boolean } = {}): Promise<{ path: string; relativePath: string; created: boolean }> {
    if (this.readOnly) {
      throw new SafetyError('workspace_read_only', 'This workspace is read-only.')
    }
    const target = this.resolveForWrite(candidate)
    await this.assertRealInside(target)
    const existing = await this.lstatOptional(target)
    if (existing) {
      if (existing.isDirectory()) {
        return Object.freeze({ path: target, relativePath: this.relative(target), created: false })
      }
      throw new SafetyError('path_exists', 'A file already exists at that path.')
    }
    if (options.recursive !== true) {
      const parentStats = await this.statOptional(path.dirname(target))
      if (!parentStats || !parentStats.isDirectory()) {
        throw new SafetyError('path_not_found', 'The parent folder does not exist.')
      }
    }
    try {
      await this.fs.mkdir(target, { recursive: options.recursive === true })
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
    return Object.freeze({ path: target, relativePath: this.relative(target), created: true })
  }

  async remove(candidate: string, options: { recursive?: boolean } = {}): Promise<RemoveResult> {
    if (this.readOnly) {
      throw new SafetyError('workspace_read_only', 'This workspace is read-only.')
    }
    const target = this.resolveForWrite(candidate)
    await this.assertRealInside(target)
    const stats = await this.lstatOptional(target)
    if (!stats) {
      return Object.freeze({
        path: target,
        relativePath: this.relative(target),
        existed: false,
        removed: false,
      })
    }
    const type = this.entryType(stats)
    try {
      if (stats.isSymbolicLink() || stats.isFile()) {
        // Unlink a link itself; never follow it.
        await this.fs.unlink(target)
      } else if (stats.isDirectory()) {
        if (options.recursive === true) {
          await this.removeTree(target, 0, { entries: 0 })
        } else {
          await this.fs.rmdir(target)
        }
      } else {
        await this.fs.unlink(target)
      }
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
    return Object.freeze({
      path: target,
      relativePath: this.relative(target),
      existed: true,
      removed: true,
      type,
    })
  }

  async move(
    from: string,
    to: string,
    options: { overwrite?: boolean } = {},
  ): Promise<{ from: string; to: string; overwritten: boolean }> {
    if (this.readOnly) {
      throw new SafetyError('workspace_read_only', 'This workspace is read-only.')
    }
    const source = this.resolveForWrite(from)
    const target = this.resolveForWrite(to)
    await this.assertRealInside(source)
    await this.assertRealInside(target)
    const sourceStats = await this.lstatOptional(source)
    if (!sourceStats) throw new SafetyError('path_not_found', 'The source does not exist.')
    const parentStats = await this.statOptional(path.dirname(target))
    if (!parentStats || !parentStats.isDirectory()) {
      throw new SafetyError('path_not_found', 'The destination folder does not exist.')
    }
    const destination = await this.lstatOptional(target)
    let overwritten = false
    if (destination) {
      if (destination.isDirectory()) {
        throw new SafetyError('not_a_file', 'The destination is a folder.')
      }
      if (options.overwrite !== true) {
        throw new SafetyError('path_exists', 'The destination already exists.')
      }
      if (destination.isSymbolicLink()) {
        throw new SafetyError('workspace_symlink_denied', 'The destination is a link; refusing to replace it.')
      }
      try {
        await this.fs.unlink(target)
      } catch (error) {
        throw mapFsError(error, this.relative(target))
      }
      overwritten = true
    }
    try {
      await this.fs.rename(source, target)
    } catch (error) {
      throw mapFsError(error, this.relative(source))
    }
    return Object.freeze({ from: source, to: target, overwritten })
  }

  /** Create a folder and its parents, each step staying inside the workspace. */
  async ensureDirectory(candidate: string): Promise<void> {
    const target = this.resolve(candidate)
    if (target === this.root) return
    await this.assertRealInside(target)
    try {
      await this.fs.mkdir(target, { recursive: true })
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
  }

  private async readBuffer(target: string): Promise<Buffer> {
    try {
      return await this.fs.readFile(target)
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
  }

  private async realRoot(): Promise<string> {
    if (this.realRootCache !== null) return this.realRootCache
    try {
      this.realRootCache = await this.fs.realpath(this.root)
      return this.realRootCache
    } catch (error) {
      throw mapFsError(error, '.')
    }
  }

  private async deepestExisting(target: string): Promise<string> {
    let probe = target
    for (let depth = 0; depth < 64; depth += 1) {
      const stats = await this.lstatOptional(probe)
      if (stats) return probe
      const parent = path.dirname(probe)
      if (parent === probe) {
        throw new SafetyError('path_not_found', 'That path does not exist.')
      }
      probe = parent
    }
    throw new SafetyError('tree_too_large', 'That path is nested too deeply.')
  }

  private async lstatOptional(target: string): Promise<StatsLike | null> {
    try {
      return await this.fs.lstat(target)
    } catch (error) {
      if (isNotFound(error)) return null
      throw mapFsError(error, this.relative(target))
    }
  }

  private async statOptional(target: string): Promise<StatsLike | null> {
    try {
      return await this.fs.stat(target)
    } catch (error) {
      if (isNotFound(error)) return null
      throw mapFsError(error, this.relative(target))
    }
  }

  private entryType(stats: StatsLike): EntryType {
    if (stats.isSymbolicLink()) return 'symlink'
    if (stats.isDirectory()) return 'directory'
    if (stats.isFile()) return 'file'
    return 'other'
  }

  private async removeTree(target: string, depth: number, counter: { entries: number }): Promise<void> {
    if (depth > this.maxDepth) {
      throw new SafetyError('tree_too_large', 'That folder is nested too deeply to remove safely.')
    }
    await this.assertRealInside(target)
    let names: string[]
    try {
      names = await this.fs.readdir(target)
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
    for (const name of names) {
      counter.entries += 1
      if (counter.entries > this.maxTreeEntries) {
        throw new SafetyError('tree_too_large', 'That folder has too many entries to remove safely.')
      }
      const child = path.join(target, name)
      const stats = await this.lstatOptional(child)
      if (!stats) continue
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        try {
          await this.fs.unlink(child)
        } catch (error) {
          throw mapFsError(error, this.relative(child))
        }
        continue
      }
      await this.removeTree(child, depth + 1, counter)
    }
    try {
      await this.fs.rmdir(target)
    } catch (error) {
      throw mapFsError(error, this.relative(target))
    }
  }
}
