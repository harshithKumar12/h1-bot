import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CheckpointRecord, DurableRuntime, TodoInput } from '@h1bot/runtime'
import { BoundedWorkspace, SafetyError } from '@h1bot/safety'
import { badRequest, conflict, notFound } from './errors.js'

/**
 * Checkpoint browsing and confirmed revert over the local API (R2, R10).
 *
 * The durable runtime owns checkpoints and their workspace snapshots. This
 * service reads the snapshot as the desired state and the live workspace through
 * S6's `BoundedWorkspace`, so a revert never touches a path outside the bot's
 * folder and never follows a symlink. It deliberately does not call
 * `DurableRuntime.revert`, which restores through raw `fs`; writes here always go
 * through the same bounded workspace the tools use.
 */

const MAX_DIFF_FILES = 2_000
const MAX_DIFF_BYTES = 24 * 1024 * 1024
const MAX_FILE_BYTES = 8 * 1024 * 1024
const IGNORED_DIRS = new Set(['.git', 'node_modules', '.h1bot'])

export type CheckpointFileStatus = 'added' | 'modified' | 'removed'

export interface CheckpointSummary {
  readonly id: string
  readonly label?: string
  readonly stepId?: string
  readonly createdAt: number
  readonly hasSnapshot: boolean
  readonly files?: number
  readonly bytes?: number
}

export interface CheckpointFileChange {
  readonly path: string
  readonly status: CheckpointFileStatus
  /** Size in the checkpoint snapshot, or null when the file did not exist. */
  readonly beforeBytes: number | null
  /** Size in the workspace now, or null when the file no longer exists. */
  readonly afterBytes: number | null
}

export interface CheckpointDiff {
  readonly taskId: string
  readonly checkpointId: string
  readonly files: readonly CheckpointFileChange[]
  readonly truncated: boolean
}

export interface CheckpointRevert {
  readonly taskId: string
  readonly checkpointId: string
  readonly restored: readonly string[]
  readonly removed: readonly string[]
}

interface SnapshotFile {
  readonly absolute: string
  readonly bytes: number
}

interface WorkspaceFile {
  readonly relativePath: string
  readonly bytes: number
}

function summaryOf(checkpoint: CheckpointRecord): CheckpointSummary {
  return {
    id: checkpoint.id,
    createdAt: checkpoint.createdAt,
    hasSnapshot: checkpoint.snapshot !== undefined,
    ...(checkpoint.label === undefined ? {} : { label: checkpoint.label }),
    ...(checkpoint.stepId === undefined ? {} : { stepId: checkpoint.stepId }),
    ...(checkpoint.snapshot === undefined
      ? {}
      : { files: checkpoint.snapshot.files, bytes: checkpoint.snapshot.bytes }),
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR')
  )
}

/** Read the app-owned snapshot directory. The snapshotter never stores links. */
async function readSnapshotFiles(dir: string): Promise<Map<string, SnapshotFile>> {
  const files = new Map<string, SnapshotFile>()
  async function visit(directory: string, relative: string): Promise<void> {
    let entries
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error) && relative === '') {
        throw notFound('snapshot_missing', 'The checkpoint snapshot is no longer on disk.')
      }
      throw error
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(directory, entry.name)
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        await visit(absolute, child)
        continue
      }
      if (!entry.isFile()) continue
      const stats = await fs.stat(absolute)
      files.set(child, { absolute, bytes: stats.size })
    }
  }
  await visit(dir, '')
  return files
}

/** Walk the live workspace through S6, bounded and never following links. */
async function readWorkspaceFiles(
  workspace: BoundedWorkspace,
  start: string,
  budget: { files: number; bytes: number },
): Promise<{ files: Map<string, WorkspaceFile>; truncated: boolean }> {
  const files = new Map<string, WorkspaceFile>()
  let truncated = false
  let seen = 0
  let bytes = 0

  async function visit(relative: string, depth: number): Promise<void> {
    if (seen > budget.files || bytes > budget.bytes || depth > 32) {
      truncated = true
      return
    }
    const listing = await workspace.listDir(relative)
    if (listing.truncated) truncated = true
    for (const entry of listing.entries) {
      seen += 1
      if (seen > budget.files) {
        truncated = true
        return
      }
      if (entry.type === 'directory') {
        if (IGNORED_DIRS.has(entry.name)) continue
        await visit(relative === '.' ? entry.name : `${relative}/${entry.name}`, depth + 1)
        continue
      }
      // Symlinks and special files are never read, so their contents cannot
      // influence the diff or be overwritten by a revert.
      if (entry.type !== 'file') continue
      bytes += entry.size
      if (bytes > budget.bytes) {
        truncated = true
        return
      }
      files.set(relative === '.' ? entry.name : `${relative}/${entry.name}`, {
        relativePath: relative === '.' ? entry.name : `${relative}/${entry.name}`,
        bytes: entry.size,
      })
    }
  }

  await visit(start, 0)
  return { files, truncated }
}

function todosFromState(state: unknown): TodoInput[] | null {
  if (state === null || typeof state !== 'object' || !('todos' in state)) return null
  const todos = (state as { todos?: unknown }).todos
  if (!Array.isArray(todos)) return null
  const output: TodoInput[] = []
  for (const item of todos) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.title !== 'string' || record.title.trim() === '') continue
    const status = record.status
    output.push({
      ...(typeof record.id === 'string' ? { id: record.id } : {}),
      title: record.title,
      ...(typeof record.detail === 'string' ? { detail: record.detail } : {}),
      ...(status === 'pending' || status === 'in_progress' || status === 'done' || status === 'skipped'
        ? { status }
        : {}),
    })
  }
  return output
}

export class CheckpointService {
  private readonly runtime: DurableRuntime

  constructor(runtime: DurableRuntime) {
    this.runtime = runtime
  }

  async list(taskId: string): Promise<CheckpointSummary[]> {
    await this.requireTask(taskId)
    return (await this.runtime.listCheckpoints(taskId)).map(summaryOf)
  }

  async diff(taskId: string, checkpointId: string): Promise<CheckpointDiff> {
    const task = await this.requireTask(taskId)
    const checkpoint = this.requireCheckpoint(taskId, checkpointId)
    const snapshot = checkpoint.snapshot
    if (snapshot === undefined) {
      throw badRequest('checkpoint_without_snapshot', 'This checkpoint has no workspace snapshot to compare.')
    }

    const desired = await readSnapshotFiles(snapshot.dir)
    const workspace = new BoundedWorkspace({
      root: task.workspaceDir,
      readOnly: true,
      maxReadBytes: MAX_FILE_BYTES,
      maxWriteBytes: MAX_FILE_BYTES,
    })
    const current = await readWorkspaceFiles(workspace, '.', {
      files: MAX_DIFF_FILES,
      bytes: MAX_DIFF_BYTES,
    })

    let truncated = current.truncated
    let size = 0
    const paths = new Set([...desired.keys(), ...current.files.keys()])
    const changes: CheckpointFileChange[] = []
    for (const relativePath of [...paths].toSorted((left, right) => left.localeCompare(right))) {
      if (changes.length >= MAX_DIFF_FILES) {
        truncated = true
        break
      }
      const before = desired.get(relativePath)
      const after = current.files.get(relativePath)
      if (before !== undefined && after === undefined) {
        size += before.bytes
        if (size > MAX_DIFF_BYTES) {
          truncated = true
          break
        }
        changes.push({ path: relativePath, status: 'removed', beforeBytes: before.bytes, afterBytes: null })
        continue
      }
      if (before === undefined && after !== undefined) {
        size += after.bytes
        if (size > MAX_DIFF_BYTES) {
          truncated = true
          break
        }
        changes.push({ path: relativePath, status: 'added', beforeBytes: null, afterBytes: after.bytes })
        continue
      }
      if (before === undefined || after === undefined) continue
      size += after.bytes
      if (size > MAX_DIFF_BYTES) {
        truncated = true
        break
      }
      if (before.bytes !== after.bytes) {
        changes.push({ path: relativePath, status: 'modified', beforeBytes: before.bytes, afterBytes: after.bytes })
        continue
      }
      let same: boolean
      try {
        const [snapshotContent, workspaceContent] = await Promise.all([
          fs.readFile(before.absolute, { encoding: 'base64' }),
          workspace.readFile(relativePath, { encoding: 'base64' }),
        ])
        same = snapshotContent === workspaceContent.content
      } catch (error) {
        if (error instanceof SafetyError && error.safetyCode === 'file_too_large') {
          truncated = true
          continue
        }
        throw error
      }
      if (!same) {
        changes.push({ path: relativePath, status: 'modified', beforeBytes: before.bytes, afterBytes: after.bytes })
      }
    }

    return { taskId, checkpointId, files: changes, truncated }
  }

  async revert(taskId: string, checkpointId: string): Promise<CheckpointRevert> {
    const task = await this.requireTask(taskId)
    if (task.state === 'running') {
      throw conflict('task_running', 'Pause the task before reverting it.')
    }
    const checkpoint = this.requireCheckpoint(taskId, checkpointId)
    const snapshot = checkpoint.snapshot
    if (snapshot === undefined) {
      throw badRequest('checkpoint_without_snapshot', 'This checkpoint has no workspace snapshot to restore.')
    }

    const diff = await this.diff(taskId, checkpointId)
    if (diff.truncated) {
      throw conflict(
        'diff_truncated',
        'This checkpoint is too large or has files that cannot be compared safely, so it cannot be reverted.',
      )
    }

    const workspace = new BoundedWorkspace({
      root: task.workspaceDir,
      maxReadBytes: MAX_FILE_BYTES,
      maxWriteBytes: MAX_FILE_BYTES,
    })
    const restored: string[] = []
    const removed: string[] = []

    for (const change of diff.files) {
      if (change.status === 'added') {
        const result = await workspace.remove(change.path)
        if (result.removed) removed.push(change.path)
        continue
      }
      const source = path.join(snapshot.dir, change.path)
      const content = await fs.readFile(source, { encoding: 'base64' })
      await workspace.writeFile(change.path, content, {
        encoding: 'base64',
        createParents: true,
        overwrite: true,
      })
      restored.push(change.path)
    }

    const todos = todosFromState(checkpoint.state)
    if (todos !== null) await this.runtime.setTodos(taskId, todos)
    await this.runtime.appendEvent(taskId, 'checkpoint.reverted', {
      checkpointId,
      restored: restored.length,
      removed: removed.length,
      via: 'local-api',
    })

    return { taskId, checkpointId, restored, removed }
  }

  private async requireTask(taskId: string) {
    const task = await this.runtime.getTask(taskId)
    if (task === null) throw notFound('unknown_task', 'That task does not exist.')
    return task
  }

  private requireCheckpoint(taskId: string, checkpointId: string): CheckpointRecord {
    const checkpoint = this.runtime.getCheckpoint(checkpointId)
    if (checkpoint === null || checkpoint.taskId !== taskId) {
      throw notFound('unknown_checkpoint', 'That checkpoint does not belong to this task.')
    }
    return checkpoint
  }
}
