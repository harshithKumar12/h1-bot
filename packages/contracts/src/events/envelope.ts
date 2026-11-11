import type { EventId } from '../types/ids.js'

/**
 * Canonical event types emitted across the runtime, harness adapter, safety and
 * automation packages. `EventEnvelope.type` is intentionally open (`string`)
 * so a session can emit experimental types, but these are the shared ones.
 */
export const KNOWN_EVENT_TYPES = [
  'task.created',
  'task.state',
  'task.cancelled',
  'task.done',
  'step.start',
  'step.end',
  'checkpoint.saved',
  'agent.message',
  'tool.call',
  'tool.result',
  'approval.request',
  'approval.resolved',
  // Harness adaptation (HX1–HX16). Additive: old readers ignore unknown types.
  'approval.requested',
  'approval.decided',
  'approval.expired',
  'approval.escalated',
  'approval.bundle',
  'notification.sent',
  'budget.configured',
  'budget.warning',
  'budget.exceeded',
  'run.paused',
  'run.resumed',
  'run.takeover',
  'progress.updated',
  'policy.decision',
  'context.compacted',
  'audit.model_call',
  'sandbox.created',
  'sandbox.snapshot',
  'sandbox.persisted',
  'sandbox.destroyed',
  'credential.lease',
  'credential.revoked',
  'trigger.received',
  'trigger.deduplicated',
  'delegation.started',
  'delegation.finished',
  'autonomy.changed',
  'standing_approval.granted',
  'standing_approval.revoked',
  'retry.scheduled',
  'error',
  'diagnostic',
] as const

export type KnownEventType = (typeof KNOWN_EVENT_TYPES)[number]

/**
 * The one envelope every visible thing travels in. `seq` is monotonic per task
 * (starting at 1) so clients can order and de-duplicate; `ts` is epoch ms UTC.
 */
export interface EventEnvelope<T = unknown> {
  readonly id: EventId
  readonly taskId: string
  readonly botId: string
  readonly seq: number
  readonly type: KnownEventType | string
  readonly ts: number
  readonly payload: T
}

/** Input needed to build an envelope; the store assigns id + seq. */
export interface EventDraft<T = unknown> {
  readonly taskId: string
  readonly botId: string
  readonly type: KnownEventType | string
  readonly payload: T
  /** Optional override; defaults to Date.now(). */
  readonly ts?: number
}

function randomId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  // Deterministic-enough fallback for environments without Web Crypto.
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Build an envelope. `seq` is supplied by the caller (the runtime owns the
 * per-task counter) so this stays pure and testable.
 */
export function makeEvent<T>(draft: EventDraft<T>, seq: number, id: EventId = randomId()): EventEnvelope<T> {
  if (!Number.isInteger(seq) || seq < 1) {
    throw new RangeError(`event seq must be a positive integer, got ${seq}`)
  }
  return {
    id,
    taskId: draft.taskId,
    botId: draft.botId,
    seq,
    type: draft.type,
    ts: draft.ts ?? Date.now(),
    payload: draft.payload,
  }
}
