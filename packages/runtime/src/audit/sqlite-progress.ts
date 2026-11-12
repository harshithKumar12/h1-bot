import type { ProgressArtifact, ProgressPort, RunId } from '@h1bot/contracts'
import type { RuntimeDatabase } from '../sqlite/database.js'

/**
 * Durable progress artifact store (HX9) over `progress_artifacts`.
 *
 * The artifact is the contract between turns: compaction may summarise the
 * message history but the plan, open todos and done todos live here. `version`
 * is monotonic and the write is a conditional upsert, so a writer holding an
 * older version can never silently replace a newer one; it gets a typed
 * `stale` result instead of an exception.
 */
export type ProgressWriteResult =
  | { readonly ok: true; readonly artifact: ProgressArtifact }
  | {
      readonly ok: false
      readonly reason: 'stale'
      readonly stored: ProgressArtifact | null
    }

interface ProgressRow {
  readonly run_id: string
  readonly task_id: string
  readonly version: number
  readonly data: string
  readonly updated_at: number
}

interface ProgressData {
  readonly plan?: unknown
  readonly openTodos?: unknown
  readonly doneTodos?: unknown
  readonly summary?: unknown
}

const COLUMNS = 'run_id, task_id, version, data, updated_at'

function readStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    out.push(item)
  }
  return out
}

/** Corrupt or malformed JSON is unreadable progress, not a crash. */
function decode(row: ProgressRow): ProgressArtifact | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(row.data)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const data = parsed as ProgressData
  const plan = readStringList(data.plan)
  const openTodos = readStringList(data.openTodos)
  const doneTodos = readStringList(data.doneTodos)
  if (plan === null || openTodos === null || doneTodos === null) return null
  return {
    runId: row.run_id,
    taskId: row.task_id,
    plan,
    openTodos,
    doneTodos,
    ...(typeof data.summary === 'string' ? { summary: data.summary } : {}),
    updatedAt: row.updated_at,
    version: row.version,
  }
}

export class SqliteProgressStore implements ProgressPort {
  constructor(private readonly db: RuntimeDatabase) {}

  async read(runId: RunId): Promise<ProgressArtifact | null> {
    const row = this.db.get<ProgressRow>(
      `SELECT ${COLUMNS} FROM progress_artifacts WHERE run_id = ?`,
      [runId],
    )
    return row ? decode(row) : null
  }

  /**
   * `ProgressPort.write` for callers that only need the contract; callers that
   * care whether the write landed read the typed result.
   */
  write(artifact: ProgressArtifact): Promise<ProgressWriteResult>
  write(artifact: ProgressArtifact): Promise<void>
  async write(artifact: ProgressArtifact): Promise<ProgressWriteResult | void> {
    const data = JSON.stringify({
      plan: artifact.plan,
      openTodos: artifact.openTodos,
      doneTodos: artifact.doneTodos,
      ...(artifact.summary === undefined ? {} : { summary: artifact.summary }),
    })
    const changed = this.db.run(
      `INSERT INTO progress_artifacts (${COLUMNS}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET
         task_id = excluded.task_id,
         version = excluded.version,
         data = excluded.data,
         updated_at = excluded.updated_at
       WHERE progress_artifacts.version < excluded.version`,
      [artifact.runId, artifact.taskId, artifact.version, data, artifact.updatedAt],
    )
    if (changed > 0) return { ok: true, artifact }
    const stored = await this.read(artifact.runId)
    return { ok: false, reason: 'stale', stored }
  }
}
