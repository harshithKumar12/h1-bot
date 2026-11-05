import type { EventEnvelope } from '@h1bot/contracts'
import type { DurableRuntime } from '@h1bot/runtime'

export interface EventFilter {
  readonly taskId?: string
  readonly botId?: string
}

export type EventListener = (event: EventEnvelope) => void

/**
 * Fans runtime events out to every connected renderer.
 *
 * The runtime only subscribes per task; the hub keeps one runtime subscription
 * per watched task and filters by bot or task for each SSE client. Watching is
 * idempotent, so calling it from a route or at boot is safe.
 */
export class RuntimeEventHub {
  private readonly runtime: DurableRuntime
  private readonly unwatchers = new Map<string, () => void>()
  private readonly listeners = new Set<{ readonly filter: EventFilter; readonly handler: EventListener }>()
  private closed = false

  constructor(runtime: DurableRuntime) {
    this.runtime = runtime
  }

  /** Start forwarding events for a task. Returns a no-op when already watched. */
  watch(taskId: string): void {
    if (this.closed || this.unwatchers.has(taskId)) return
    const unsubscribe = this.runtime.subscribe(taskId, (event) => this.emit(event))
    this.unwatchers.set(taskId, unsubscribe)
  }

  watchMany(taskIds: readonly string[]): void {
    for (const taskId of taskIds) this.watch(taskId)
  }

  /** New bots and tasks announce themselves; keep their streams live too. */
  watchAll(tasks: readonly { readonly id: string }[]): void {
    this.watchMany(tasks.map((task) => task.id))
  }

  subscribe(filter: EventFilter, handler: EventListener): () => void {
    const entry = { filter, handler }
    this.listeners.add(entry)
    if (filter.taskId !== undefined) this.watch(filter.taskId)
    return () => {
      this.listeners.delete(entry)
    }
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  get watchedCount(): number {
    return this.unwatchers.size
  }

  close(): void {
    this.closed = true
    for (const unsubscribe of this.unwatchers.values()) unsubscribe()
    this.unwatchers.clear()
    this.listeners.clear()
  }

  private emit(event: EventEnvelope): void {
    for (const listener of this.listeners) {
      if (listener.filter.taskId !== undefined && listener.filter.taskId !== event.taskId) continue
      if (listener.filter.botId !== undefined && listener.filter.botId !== event.botId) continue
      listener.handler(event)
    }
  }
}
