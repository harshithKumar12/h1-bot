import { BoundedWorkspace, type EntryType } from '@h1bot/safety'

/**
 * Read-only, bounded folder tree for the workspace panel (G6/V1).
 *
 * The renderer picks a bot and a relative folder; this walk returns only what
 * is inside that bot's workspace. It never follows a symlink (links are reported
 * as entries), skips dependency/VCS folders and caps both depth and entry count
 * so a huge repository cannot stall the local server.
 */

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.h1bot'])
const DEFAULT_DEPTH = 2
const MAX_DEPTH = 8
const DEFAULT_MAX_ENTRIES = 2_000
const MAX_MAX_ENTRIES = 5_000

export interface WorkspaceTreeEntry {
  /** Path relative to the workspace root, using forward slashes. */
  readonly path: string
  readonly name: string
  readonly type: EntryType
  readonly size: number
  readonly mtimeMs: number
  /** 0 for a direct child of the requested folder. */
  readonly depth: number
}

export interface WorkspaceTree {
  /** The requested folder, relative to the workspace root. */
  readonly path: string
  readonly entries: readonly WorkspaceTreeEntry[]
  readonly truncated: boolean
}

export interface WorkspaceTreeOptions {
  readonly root: string
  readonly path?: string
  readonly depth?: number
  readonly maxEntries?: number
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function normalizeStart(value: string | undefined): string {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? '.' : trimmed
}

export async function readWorkspaceTree(options: WorkspaceTreeOptions): Promise<WorkspaceTree> {
  const start = normalizeStart(options.path)
  const maxDepth = clamp(options.depth ?? DEFAULT_DEPTH, 0, MAX_DEPTH)
  const maxEntries = clamp(options.maxEntries ?? DEFAULT_MAX_ENTRIES, 1, MAX_MAX_ENTRIES)
  const workspace = new BoundedWorkspace({
    root: options.root,
    readOnly: true,
    maxListEntries: maxEntries,
    maxDepth: MAX_DEPTH + 1,
  })

  const entries: WorkspaceTreeEntry[] = []
  let truncated = false

  async function visit(relative: string, depth: number): Promise<void> {
    const listing = await workspace.listDir(relative)
    if (listing.truncated) truncated = true
    for (const entry of listing.entries) {
      if (entries.length >= maxEntries) {
        truncated = true
        return
      }
      if (entry.type === 'directory' && IGNORED_DIRS.has(entry.name)) continue
      const child = relative === '.' ? entry.name : `${relative}/${entry.name}`
      entries.push({
        path: child,
        name: entry.name,
        type: entry.type,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        depth,
      })
      if (entry.type === 'directory' && depth < maxDepth) await visit(child, depth + 1)
    }
  }

  await visit(start, 0)
  return { path: start, entries, truncated }
}
