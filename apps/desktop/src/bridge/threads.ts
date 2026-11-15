import type { ApprovalOutcome, EventEnvelope } from '@h1bot/contracts'
import type { ThreadItem } from '../renderer/data/types.js'

/**
 * Maps durable runtime events to the renderer's thread rows.
 *
 * Bots and threads are view models: the source of truth is the runtime event
 * log. Each event becomes at most one row, and an `approval.resolved` event
 * updates the matching `approval.request` row in place.
 */

interface TaskHint {
  readonly workspaceDir: string
  /** Durable task state; a finished task cannot still be waiting for a human. */
  readonly state?: string
  readonly updatedAt?: number
  /**
   * Request ids the live gate still holds. After a restart the gate is empty,
   * and an old ask that it no longer holds is stale even if no expiry event
   * was written before the crash.
   */
  readonly liveApprovalIds?: ReadonlySet<string>
}

export type TaskHints = Readonly<Record<string, TaskHint>>

/** States in which an unresolved approval row cannot still be actionable. */
const STALE_TASK_STATES: ReadonlySet<string> = new Set(['done', 'cancelled', 'failed'])

function staleApproval(row: Extract<ThreadItem, { kind: 'approval' }>, hint: TaskHint): boolean {
  if (hint.state !== undefined && STALE_TASK_STATES.has(hint.state)) return true
  if (hint.liveApprovalIds === undefined) return false
  if (hint.liveApprovalIds.has(row.requestId)) return false
  // A running task may already hold a durable ask the in-memory gate does not
  // know about, so leave `running` and `waiting_approval` alone.
  return hint.state === 'paused' || hint.state === 'queued'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function stringField(value: unknown, ...names: readonly string[]): string | null {
  const record = asRecord(value)
  if (record === null) return typeof value === 'string' ? value : null
  for (const name of names) {
    const candidate = record[name]
    if (typeof candidate === 'string' && candidate !== '') return candidate
  }
  return null
}

/** The most operation-like field of a tool input, for a one-line row. */
export function summariseToolCall(name: string, input: unknown): string {
  const record = asRecord(input)
  if (record !== null) {
    const direct = stringField(record, 'command', 'cmd', 'path', 'file', 'url', 'query')
    if (direct !== null) return direct
  }
  if (typeof input === 'string' && input !== '') return input
  return name
}

function detailOf(input: unknown): string {
  if (input === undefined || input === null) return ''
  if (typeof input === 'string') return input
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return String(input)
  }
}

function asOutcome(value: unknown): ApprovalOutcome | null {
  return value === 'approved' || value === 'rejected' ? value : null
}

export function eventToThreadItem(
  event: EventEnvelope,
  hints: TaskHints,
  pending: Map<string, Extract<ThreadItem, { kind: 'approval' }>>,
): ThreadItem | null {
  const payload = asRecord(event.payload)
  switch (event.type) {
    case 'task.created': {
      const goal = stringField(event.payload, 'goal')
      if (goal === null) return null
      return {
        kind: 'message',
        id: event.id,
        role: 'user',
        text: goal,
        ts: event.ts,
        attachments: [],
      }
    }
    case 'agent.message': {
      const text = stringField(event.payload, 'text', 'message')
      if (text === null) return null
      return {
        kind: 'message',
        id: event.id,
        role: 'agent',
        text,
        ts: event.ts,
        attachments: [],
      }
    }
    case 'tool.call': {
      const call = asRecord(payload?.call) ?? asRecord(event.payload)
      if (call === null) return null
      const name = stringField(call, 'name') ?? 'Tool'
      const input = call.input
      return {
        kind: 'tool',
        id: event.id,
        name,
        summary: summariseToolCall(name, input),
        detail: detailOf(input),
        ts: event.ts,
      }
    }
    case 'checkpoint.saved': {
      const label = stringField(event.payload, 'label') ?? 'Progress saved'
      return { kind: 'checkpoint', id: event.id, label, ts: event.ts }
    }
    case 'approval.request': {
      const requestId = stringField(event.payload, 'requestId')
      if (requestId === null) return null
      const call = asRecord(payload?.toolCall) ?? asRecord(payload)
      const name = call === null ? 'Tool' : (stringField(call, 'name') ?? 'Tool')
      const input = call?.input
      const reason = stringField(event.payload, 'reason') ?? 'This step needs your approval.'
      const expiresAt = payload?.expiresAt
      const row: Extract<ThreadItem, { kind: 'approval' }> = {
        kind: 'approval',
        id: event.id,
        requestId,
        taskId: event.taskId,
        operation: summariseToolCall(name, input),
        workspaceDir: hints[event.taskId]?.workspaceDir ?? '',
        reason,
        ts: event.ts,
        ...(typeof expiresAt === 'number' ? { expiresAt } : {}),
      }
      pending.set(requestId, row)
      return row
    }
    case 'approval.resolved': {
      const requestId = stringField(event.payload, 'requestId')
      const outcome = asOutcome(payload?.outcome)
      if (requestId === null || outcome === null) return null
      const row = pending.get(requestId)
      if (row === undefined) return null
      // The in-memory gate reports its own timeout as a rejection with
      // `reason: 'expired'`; it is an expiry, not a human decision.
      const settled: Extract<ThreadItem, { kind: 'approval' }> =
        stringField(event.payload, 'reason') === 'expired'
          ? { ...row, expired: true, decidedAt: event.ts }
          : { ...row, outcome, decidedAt: event.ts }
      pending.set(requestId, settled)
      return settled
    }
    case 'approval.expired': {
      const requestId = stringField(event.payload, 'requestId')
      if (requestId === null) return null
      const row = pending.get(requestId)
      if (row === undefined) return null
      const expired = { ...row, expired: true, decidedAt: event.ts }
      pending.set(requestId, expired)
      return expired
    }
    case 'error': {
      const message = stringField(event.payload, 'message')
      if (message === null) return null
      // Keep the runtime's classification visible so the user can tell a
      // network failure from a permission or retry failure (V3).
      const kind = stringField(event.payload, 'kind') ?? 'error'
      const code = stringField(event.payload, 'code')
      const label = code === null ? kind : `${kind} · ${code}`
      return {
        kind: 'message',
        id: event.id,
        role: 'agent',
        text: `Stopped (${label}): ${message}`,
        ts: event.ts,
        attachments: [],
      }
    }
    default:
      return null
  }
}

/**
 * Build one bot thread from the server's `Record<taskId, EventEnvelope[]>`.
 * Rows are ordered by timestamp, then by per-task sequence so a tie is stable.
 */
export function eventsToThread(
  eventsByTask: Readonly<Record<string, readonly EventEnvelope[]>>,
  hints: TaskHints,
): ThreadItem[] {
  // A resolved approval must replace the request row rather than append a new
  // one, so both share a key and the later event wins.
  const byKey = new Map<string, ThreadItem>()
  const pending = new Map<string, Extract<ThreadItem, { kind: 'approval' }>>()
  for (const events of Object.values(eventsByTask)) {
    // The spread already copies; the ES2022 lib target has no Array#toSorted.
    // oxlint-disable-next-line unicorn/no-array-sort
    for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
      const item = eventToThreadItem(event, hints, pending)
      if (item === null) continue
      byKey.set(item.kind === 'approval' ? `${item.taskId}:${item.requestId}` : item.id, item)
    }
  }
  // A crash can leave an ask with no expiry event. Settle it from the durable
  // task state (and the live gate) so a finished task never keeps a card.
  for (const [key, item] of byKey) {
    if (item.kind !== 'approval' || item.outcome !== undefined || item.expired === true) continue
    const hint = hints[item.taskId]
    if (hint === undefined || !staleApproval(item, hint)) continue
    byKey.set(key, { ...item, expired: true, decidedAt: hint.updatedAt ?? item.ts })
  }
  // The spread already copies; the ES2022 lib target has no Array#toSorted.
  // oxlint-disable-next-line unicorn/no-array-sort
  return [...byKey.values()].sort((left, right) => left.ts - right.ts)
}
