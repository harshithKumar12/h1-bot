import type { RunId, TaskId } from '../types/ids.js'

/**
 * The durable progress artifact (HX9). Compaction may summarise the message
 * history, but it must never drop this: the plan, the open todos and the done
 * list are the contract between turns. The harness reads it at the start of
 * every turn and after every restart.
 */
export interface ProgressArtifact {
  readonly runId: RunId
  readonly taskId: TaskId
  readonly plan: readonly string[]
  readonly openTodos: readonly string[]
  readonly doneTodos: readonly string[]
  readonly summary?: string
  readonly updatedAt: number
  /** Monotonic; a writer refuses to overwrite a newer version. */
  readonly version: number
}

export interface ProgressPort {
  read(runId: RunId): Promise<ProgressArtifact | null>
  write(artifact: ProgressArtifact): Promise<void>
}
