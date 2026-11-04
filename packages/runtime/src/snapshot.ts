import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  statSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { FatalError } from '@h1bot/contracts'
import type { WorkspaceSnapshotMeta } from './types.js'

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.h1bot'])

interface WalkEntry {
  readonly absolute: string
  readonly relative: string
  readonly size: number
}

function walkFiles(root: string): WalkEntry[] {
  const entries: WalkEntry[] = []
  if (!existsSync(root)) return entries

  function visit(directory: string): void {
    for (const dirent of readdirSync(directory, { withFileTypes: true })) {
      if (dirent.isSymbolicLink()) continue
      const absolute = join(directory, dirent.name)
      if (dirent.isDirectory()) {
        if (IGNORED_DIRS.has(dirent.name)) continue
        visit(absolute)
        continue
      }
      if (!dirent.isFile()) continue
      entries.push({
        absolute,
        relative: relative(root, absolute),
        size: statSync(absolute).size,
      })
    }
  }

  visit(root)
  entries.sort((left, right) => left.relative.localeCompare(right.relative))
  return entries
}

function assertInside(root: string, candidate: string): void {
  const resolvedRoot = resolve(root)
  const resolvedCandidate = resolve(candidate)
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(resolvedRoot + sep)) {
    throw new FatalError(`Path escapes the workspace: ${candidate}`, { code: 'workspace_escape' })
  }
}

/**
 * Captures the bounded workspace before/after a step so a bad change can be
 * reverted (R10). Content is copied to an app-owned directory outside the
 * workspace; ignored directories (.git, node_modules, .h1bot) are not touched.
 */
export class WorkspaceSnapshotter {
  private readonly baseDir: string
  private readonly maxFiles: number
  private readonly maxBytes: number

  constructor(baseDir: string, limits: { maxFiles?: number; maxBytes?: number } = {}) {
    this.baseDir = resolve(baseDir)
    this.maxFiles = limits.maxFiles ?? 20_000
    this.maxBytes = limits.maxBytes ?? 256 * 1024 * 1024
  }

  capture(workspaceDir: string, id: string, now: number = Date.now()): WorkspaceSnapshotMeta {
    const root = resolve(workspaceDir)
    if (!existsSync(root)) {
      throw new FatalError(`Workspace does not exist: ${root}`, { code: 'workspace_missing' })
    }
    const dir = join(this.baseDir, id, 'files')
    mkdirSync(dir, { recursive: true })

    const files = walkFiles(root)
    if (files.length > this.maxFiles) {
      rmSync(join(this.baseDir, id), { recursive: true, force: true })
      throw new FatalError(`Workspace has ${files.length} files, limit is ${this.maxFiles}`, {
        code: 'snapshot_too_large',
      })
    }

    let bytes = 0
    try {
      for (const file of files) {
        bytes += file.size
        if (bytes > this.maxBytes) {
          throw new FatalError(`Workspace snapshot exceeds ${this.maxBytes} bytes`, {
            code: 'snapshot_too_large',
          })
        }
        assertInside(root, file.absolute)
        const target = join(dir, file.relative)
        assertInside(dir, target)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(file.absolute, target)
      }
    } catch (error) {
      rmSync(join(this.baseDir, id), { recursive: true, force: true })
      throw error
    }

    return { id, workspaceDir: root, dir, files: files.length, bytes, createdAt: now }
  }

  /** Restores the workspace to the snapshot, deleting files created since. */
  restore(meta: WorkspaceSnapshotMeta): { restored: string[]; removed: string[] } {
    const root = resolve(meta.workspaceDir)
    const snapshotFiles = join(meta.dir)
    if (!existsSync(meta.dir)) {
      throw new FatalError(`Checkpoint snapshot is missing: ${meta.dir}`, { code: 'snapshot_missing' })
    }

    const desired = new Map<string, string>()
    for (const dirent of readdirRecursive(snapshotFiles)) desired.set(dirent.relative, dirent.absolute)

    const current = walkFiles(root)
    const removed: string[] = []
    for (const file of current) {
      if (desired.has(file.relative)) continue
      assertInside(root, file.absolute)
      rmSync(file.absolute, { force: true })
      removed.push(file.relative)
    }
    removeEmptyDirectories(root)

    const restored: string[] = []
    for (const [relativePath, absolute] of desired) {
      const target = join(root, relativePath)
      assertInside(root, target)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(absolute, target)
      restored.push(relativePath)
    }
    restored.sort()

    // ES2022 lib (tsconfig.base) has no Array#toSorted.
    // oxlint-disable-next-line unicorn/no-array-sort
    return { restored, removed: removed.sort() }
  }
}

function readdirRecursive(root: string): Array<{ absolute: string; relative: string }> {
  const results: Array<{ absolute: string; relative: string }> = []
  if (!existsSync(root)) return results

  function visit(directory: string): void {
    for (const dirent of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, dirent.name)
      if (dirent.isDirectory()) {
        visit(absolute)
        continue
      }
      if (dirent.isFile()) results.push({ absolute, relative: relative(root, absolute) })
    }
  }
  visit(root)
  return results
}

function removeEmptyDirectories(root: string): void {
  function prune(directory: string): boolean {
    let empty = true
    for (const dirent of readdirSync(directory, { withFileTypes: true })) {
      if (dirent.isDirectory()) {
        if (!prune(join(directory, dirent.name))) empty = false
      } else {
        empty = false
      }
    }
    if (empty && resolve(directory) !== resolve(root)) {
      rmdirSync(directory)
      return true
    }
    return false
  }
  if (existsSync(root)) prune(root)
}

/** Test/diagnostic helper: read a file from the workspace. */
export function readWorkspaceFile(workspaceDir: string, relativePath: string): string {
  const root = resolve(workspaceDir)
  const target = join(root, relativePath)
  assertInside(root, target)
  return readFileSync(target, 'utf8')
}
