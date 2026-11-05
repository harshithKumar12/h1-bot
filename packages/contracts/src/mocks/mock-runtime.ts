import { makeEvent, type EventEnvelope } from '../events/envelope.js'
import { FatalError } from '../errors/errors.js'
import { assertTransition, canTransition, type TaskState } from '../state/task-state.js'
import type { ApprovalOutcome } from '../ports/permission.js'
import type { CheckpointData, CreateTaskInput, RuntimePort, Task, TaskFilter } from '../ports/runtime.js'
import type { CheckpointId, TaskId } from '../types/ids.js'

const DEFAULT_MAX_ATTEMPTS = 3

/**
 * In-memory RuntimePort double: enforces the same legal transitions, checkpoints,
 * idempotent creation and event log as the real durable runner (S4), so other
 * sessions can integrate before S4 merges.
 */
export class InMemoryRuntime implements RuntimePort {
  private readonly tasks = new Map<string, Task>()
  private readonly events = new Map<string, EventEnvelope[]>()
  private readonly seq = new Map<string, number>()
  private readonly subscribers = new Map<string, Set<(event: EventEnvelope) => void>>()
  private readonly idempotency = new Map<string, TaskId>()
  private readonly approvals = new Map<string, Map<string, ApprovalOutcome>>()
  private counter = 0

  async createTask(input: CreateTaskInput): Promise<Task> {
    if (input.idempotencyKey !== undefined) {
      const existingId = this.idempotency.get(input.idempotencyKey)
      if (existingId !== undefined) {
        const existing = this.tasks.get(existingId)
        if (existing) return existing
      }
    }

    this.counter += 1
    const now = Date.now()
    const id: TaskId = `task_${this.counter}`
    const task: Task = {
      id,
      botId: input.botId,
      goal: input.goal,
      state: 'queued',
      workspaceDir: input.workspaceDir,
      permissionLevel: input.permissionLevel,
      model: input.model,
      attempts: 0,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      createdAt: now,
      updatedAt: now,
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
    }
    this.tasks.set(id, task)
    this.events.set(id, [])
    this.seq.set(id, 0)
    this.subscribers.set(id, new Set())
    if (input.idempotencyKey !== undefined) this.idempotency.set(input.idempotencyKey, id)
    this.emit(id, 'task.created', { goal: input.goal, botId: input.botId })
    return task
  }

  async getTask(taskId: TaskId): Promise<Task | null> {
    return this.tasks.get(taskId) ?? null
  }

  async listTasks(filter: TaskFilter = {}): Promise<Task[]> {
    return [...this.tasks.values()].filter(
      (task) =>
        (filter.botId === undefined || task.botId === filter.botId) &&
        (filter.state === undefined || task.state === filter.state) &&
        (filter.parentId === undefined || task.parentId === filter.parentId),
    )
  }

  async transition(taskId: TaskId, to: TaskState): Promise<Task> {
    const task = this.requireTask(taskId)
    assertTransition(task.state, to)
    const startingNewAttempt = to === 'running' && (task.state === 'queued' || task.state === 'failed')
    const next: Task = {
      ...task,
      state: to,
      attempts: startingNewAttempt ? task.attempts + 1 : task.attempts,
      updatedAt: Date.now(),
    }
    this.tasks.set(taskId, next)
    this.emit(taskId, 'task.state', { from: task.state, to })
    return next
  }

  async checkpoint(taskId: TaskId, data: CheckpointData): Promise<{ checkpointId: CheckpointId }> {
    const task = this.requireTask(taskId)
    const checkpointId: CheckpointId = `cp_${taskId}_${(this.seq.get(taskId) ?? 0) + 1}`
    this.tasks.set(taskId, { ...task, lastCheckpointId: checkpointId, updatedAt: Date.now() })
    this.emit(taskId, 'checkpoint.saved', {
      checkpointId,
      ...(data.stepId === undefined ? {} : { stepId: data.stepId }),
      ...(data.label === undefined ? {} : { label: data.label }),
      state: data.state,
    })
    return { checkpointId }
  }

  async cancel(taskId: TaskId): Promise<Task> {
    const task = this.requireTask(taskId)
    if (!canTransition(task.state, 'cancelled')) return task
    const next: Task = { ...task, state: 'cancelled', updatedAt: Date.now() }
    this.tasks.set(taskId, next)
    this.emit(taskId, 'task.cancelled', { from: task.state })
    return next
  }

  async approve(taskId: TaskId, requestId: string, outcome: ApprovalOutcome): Promise<void> {
    this.requireTask(taskId)
    let decisions = this.approvals.get(taskId)
    if (!decisions) {
      decisions = new Map()
      this.approvals.set(taskId, decisions)
    }
    decisions.set(requestId, outcome)
    this.emit(taskId, 'approval.resolved', { requestId, outcome })
  }

  async appendEvent(taskId: TaskId, type: string, payload: unknown): Promise<void> {
    this.emit(taskId, type, payload)
  }

  async history(taskId: TaskId, sinceSeq = 0): Promise<EventEnvelope[]> {
    const events = this.events.get(taskId)
    if (!events) throw new FatalError(`Unknown task: ${taskId}`, { code: 'unknown_task' })
    return events.filter((event) => event.seq > sinceSeq)
  }

  subscribe(taskId: TaskId, handler: (event: EventEnvelope) => void): () => void {
    let set = this.subscribers.get(taskId)
    if (!set) {
      set = new Set()
      this.subscribers.set(taskId, set)
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
    }
  }

  private emit(taskId: TaskId, type: string, payload: unknown): EventEnvelope {
    const seq = (this.seq.get(taskId) ?? 0) + 1
    this.seq.set(taskId, seq)
    const task = this.requireTask(taskId)
    const event = makeEvent({ taskId, botId: task.botId, type, payload }, seq)
    this.events.get(taskId)?.push(event)
    for (const handler of this.subscribers.get(taskId) ?? []) handler(event)
    return event
  }

  private requireTask(taskId: TaskId): Task {
    const task = this.tasks.get(taskId)
    if (!task) throw new FatalError(`Unknown task: ${taskId}`, { code: 'unknown_task' })
    return task
  }
}
