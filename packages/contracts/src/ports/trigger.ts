import type { AccountId, BotId, RunId, TaskId } from '../types/ids.js'

export type TriggerSource = 'schedule' | 'webhook' | 'event' | 'manual' | 'external'

/**
 * One external event (HX5). `eventId` plus `source` is the natural dedupe key;
 * a caller may supply a stronger `dedupeKey`.
 */
export interface TriggerEvent {
  readonly source: TriggerSource
  readonly eventId: string
  readonly occurredAt: number
  readonly accountId?: AccountId
  readonly botId?: BotId
  /** Existing task to signal when it is waiting for input. */
  readonly taskId?: TaskId
  readonly workflowId?: string
  readonly payload?: unknown
  readonly dedupeKey?: string
}

export type TriggerOutcome =
  | { readonly kind: 'started'; readonly taskId: TaskId; readonly runId: RunId }
  | { readonly kind: 'signaled'; readonly taskId: TaskId; readonly runId: RunId }
  | { readonly kind: 'duplicate'; readonly eventKey: string; readonly taskId?: TaskId; readonly runId?: RunId }
  | { readonly kind: 'rejected'; readonly eventKey: string; readonly reason: string }

/**
 * Trigger → durable run mapping (HX5).
 *
 * `signal` either starts a new durable run or signals the run named by
 * `taskId` when it is paused/waiting. The same event delivered twice returns
 * `duplicate` and must never spawn a second run. The mapping is durable.
 */
export interface TriggerPort {
  signal(event: TriggerEvent): Promise<TriggerOutcome>
}
