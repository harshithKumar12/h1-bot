import type {
  ApprovalOutcome,
  CheckpointData,
  CreateTaskInput,
  EventEnvelope,
  RuntimePort,
  Task,
  TaskFilter,
  TaskState,
} from '@h1bot/contracts'
import { LocalApiError, parseSseJson, type LocalApiClient } from './http.js'

/**
 * `RuntimePort` over the loopback HTTP/SSE API.
 *
 * The renderer only ever sees this port; the durable runtime, the database and
 * the harness live in the local server process.
 */
export class HttpRuntimePort implements RuntimePort {
  private readonly client: LocalApiClient
  private readonly streams = new Map<string, { handlers: Set<(event: EventEnvelope) => void>; close: () => void }>()

  constructor(client: LocalApiClient) {
    this.client = client
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    return this.client.post<Task>('/api/tasks', {
      botId: input.botId,
      goal: input.goal,
      workspaceDir: input.workspaceDir,
      permissionLevel: input.permissionLevel,
      model: input.model,
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
    })
  }

  async getTask(taskId: string): Promise<Task | null> {
    try {
      return await this.client.get<Task>(`/api/tasks/${encodeURIComponent(taskId)}`)
    } catch (error) {
      if (error instanceof LocalApiError && error.status === 404) return null
      throw error
    }
  }

  async listTasks(filter: TaskFilter = {}): Promise<Task[]> {
    const query = new URLSearchParams()
    if (filter.botId !== undefined) query.set('botId', filter.botId)
    if (filter.state !== undefined) query.set('state', filter.state)
    const suffix = query.size === 0 ? '' : `?${query.toString()}`
    return this.client.get<Task[]>(`/api/tasks${suffix}`)
  }

  async transition(taskId: string, to: TaskState): Promise<Task> {
    return this.client.post<Task>(`/api/tasks/${encodeURIComponent(taskId)}/transition`, { to })
  }

  async checkpoint(taskId: string, data: CheckpointData): Promise<{ checkpointId: string }> {
    return this.client.post<{ checkpointId: string }>(`/api/tasks/${encodeURIComponent(taskId)}/checkpoints`, {
      ...(data.stepId === undefined ? {} : { stepId: data.stepId }),
      ...(data.label === undefined ? {} : { label: data.label }),
      state: data.state,
    })
  }

  async cancel(taskId: string): Promise<Task> {
    return this.client.post<Task>(`/api/tasks/${encodeURIComponent(taskId)}/cancel`)
  }

  async approve(taskId: string, requestId: string, outcome: ApprovalOutcome): Promise<void> {
    await this.client.post(`/api/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(requestId)}`, {
      outcome,
    })
  }

  async appendEvent(taskId: string, type: string, payload: unknown): Promise<void> {
    await this.client.post(`/api/tasks/${encodeURIComponent(taskId)}/events`, { type, payload })
  }

  async history(taskId: string, sinceSeq?: number): Promise<EventEnvelope[]> {
    const suffix = sinceSeq === undefined ? '' : `?since=${encodeURIComponent(String(sinceSeq))}`
    return this.client.get<EventEnvelope[]>(`/api/tasks/${encodeURIComponent(taskId)}/events${suffix}`)
  }

  subscribe(taskId: string, handler: (event: EventEnvelope) => void): () => void {
    let entry = this.streams.get(taskId)
    if (entry === undefined) {
      const handlers = new Set<(event: EventEnvelope) => void>()
      const close = this.client.openStream(
        `/api/tasks/${encodeURIComponent(taskId)}/stream`,
        (message) => {
          const event = parseSseJson<EventEnvelope>(message)
          if (event === null) return
          for (const listener of handlers) listener(event)
        },
        () => {
          this.streams.delete(taskId)
        },
      )
      entry = { handlers, close }
      this.streams.set(taskId, entry)
    }
    entry.handlers.add(handler)
    return () => {
      const current = this.streams.get(taskId)
      if (current === undefined) return
      current.handlers.delete(handler)
      if (current.handlers.size === 0) {
        current.close()
        this.streams.delete(taskId)
      }
    }
  }

  /** Close every open SSE stream; used when the window unloads. */
  dispose(): void {
    for (const entry of this.streams.values()) entry.close()
    this.streams.clear()
  }
}
