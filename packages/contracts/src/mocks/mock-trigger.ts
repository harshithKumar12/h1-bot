import type { TriggerEvent, TriggerOutcome, TriggerPort } from '../index.js'

export interface InMemoryTriggerOptions {
  readonly now?: () => number
  /** Decide what a fresh event does; tests script start vs signal. */
  readonly onEvent?: (event: TriggerEvent) => TriggerOutcome
}

/**
 * Contract mock (HX5). The same event key delivered twice returns `duplicate`
 * and never starts a second run.
 */
export class InMemoryTrigger implements TriggerPort {
  private readonly now: () => number
  private readonly onEvent: (event: TriggerEvent) => TriggerOutcome
  private readonly seen = new Map<string, TriggerOutcome>()
  private sequence = 0

  constructor(options: InMemoryTriggerOptions = {}) {
    this.now = options.now ?? Date.now
    this.onEvent =
      options.onEvent ??
      ((event) => ({
        kind: 'started',
        taskId: `ttask_${(this.sequence += 1)}`,
        runId: `trun_${this.sequence}`,
      }))
  }

  async signal(event: TriggerEvent): Promise<TriggerOutcome> {
    const key = event.dedupeKey ?? `${event.source}:${event.eventId}`
    const existing = this.seen.get(key)
    if (existing) return { kind: 'duplicate', eventKey: key }
    const outcome = this.onEvent({ ...event, occurredAt: event.occurredAt || this.now() })
    this.seen.set(key, outcome)
    return outcome
  }
}
