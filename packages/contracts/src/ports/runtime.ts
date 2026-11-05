import type { EventEnvelope } from '../events/envelope.js'
import type { TaskState } from '../state/task-state.js'
import type { BotId, CheckpointId, TaskId } from '../types/ids.js'
import type { ModelRef } from './model.js'
import type { ApprovalOutcome, PermissionLevel } from './permission.js'

export interface CreateTaskInput {
  readonly botId: BotId
  readonly goal: string
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
  readonly instructions?: string
  readonly parentId?: TaskId
  /** Duplicate prevention + idempotent creation (R7). */
  readonly idempotencyKey?: string
}

export interface Task {
  readonly id: TaskId
  readonly botId: BotId
  readonly goal: string
  readonly state: TaskState
  /** Set when this task was spawned as a sub-task (delegation, S8). */
  readonly parentId?: TaskId
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
  readonly attempts: number
  readonly maxAttempts: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastError?: { readonly kind: string; readonly code?: string; readonly message: string }
  readonly lastCheckpointId?: CheckpointId
}

export interface TaskFilter {
  readonly botId?: BotId
  readonly state?: TaskState
  readonly parentId?: TaskId
}

export interface CheckpointData {
  readonly stepId?: string
  readonly label?: string
  /** Opaque, serializable snapshot of durable progress. */
  readonly state: unknown
}

/**
 * RuntimePort: the durable runner surface (S4). Owns the state machine,
 * checkpoints, restart recovery, retries, cancellation and the event log.
 */
export interface RuntimePort {
  createTask(input: CreateTaskInput): Promise<Task>
  getTask(taskId: TaskId): Promise<Task | null>
  listTasks(filter?: TaskFilter): Promise<Task[]>
  /** Apply a legal state transition; throws FatalError on illegal moves. */
  transition(taskId: TaskId, to: TaskState): Promise<Task>
  /** Save a checkpoint and return its id. */
  checkpoint(taskId: TaskId, data: CheckpointData): Promise<{ checkpointId: CheckpointId }>
  cancel(taskId: TaskId): Promise<Task>
  /** Resolve a pending human approval for a task. */
  approve(taskId: TaskId, requestId: string, outcome: ApprovalOutcome): Promise<void>
  /**
   * Append a component-owned domain event (automation, S8) to the task's durable
   * history. The runtime assigns `id`, `seq` and `ts` and notifies subscribers.
   */
  appendEvent(taskId: TaskId, type: string, payload: unknown): Promise<void>
  /** Full (or tail) event history for a task, ordered by seq. */
  history(taskId: TaskId, sinceSeq?: number): Promise<EventEnvelope[]>
  /** Subscribe to live events for a task. Returns an unsubscribe function. */
  subscribe(taskId: TaskId, handler: (event: EventEnvelope) => void): () => void
}
