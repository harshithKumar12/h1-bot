import type {
  ApprovalDecision,
  ApprovalInboxPort,
  ApprovalPort,
  NotificationMessage,
} from '@h1bot/contracts'
import { newId } from './util.js'

export type InboxOutcome = 'approved' | 'rejected'

/** Kinds that still need a human decision. Everything else is informational. */
const ACTIONABLE_KINDS: ReadonlySet<string> = new Set([
  'approval.request',
  'approval.reminder',
  'approval.escalation',
])

export function isActionable(message: NotificationMessage): boolean {
  return ACTIONABLE_KINDS.has(message.kind)
}

/**
 * One item in the local approval queue. The queue is the offline-capable
 * channel (HX3): a message is written here before any phone/webhook delivery is
 * attempted, so a human who is at the machine still sees it.
 */
export interface InboxEntry {
  readonly messageId: string
  readonly message: NotificationMessage
  readonly enqueuedAt: number
  /** `pending` needs a decision, `decided` was answered, `info` never needed one. */
  readonly status: 'pending' | 'decided' | 'info'
  readonly outcome?: InboxOutcome
  readonly decidedBy?: string
  readonly decidedAt?: number
}

/**
 * Persistence for the local queue. The desktop app backs this with the
 * `notifications` table (migration 0009); tests use `InMemoryInboxStore`.
 */
export interface InboxStore {
  /** Insert or replace by `messageId`. */
  save(entry: InboxEntry): void | Promise<void>
  remove(messageId: string): void | Promise<void>
  /** Every item, oldest first. The local queue is small; callers filter. */
  list(): readonly InboxEntry[] | Promise<readonly InboxEntry[]>
}

export class InMemoryInboxStore implements InboxStore {
  private readonly entries = new Map<string, InboxEntry>()

  save(entry: InboxEntry): void {
    this.entries.set(entry.messageId, entry)
  }

  remove(messageId: string): void {
    this.entries.delete(messageId)
  }

  list(): readonly InboxEntry[] {
    // ES2022 lib has no Array#toSorted; the copy is not used elsewhere.
    // oxlint-disable-next-line unicorn/no-array-sort
    return [...this.entries.values()].sort((left, right) => left.enqueuedAt - right.enqueuedAt)
  }
}

/**
 * Put a message in the queue. A newer message for the same request (reminder,
 * escalation, resolution) replaces the older *pending* item, so the inbox holds
 * one actionable row per approval rather than one per notification.
 */
export async function putInboxMessage(
  store: InboxStore,
  message: NotificationMessage,
  at: number,
  idFactory: (prefix: string) => string = newId,
): Promise<string> {
  const messageId =
    typeof message.id === 'string' && message.id !== '' ? message.id : idFactory('ntf')
  const entries = await store.list()
  const existing = entries.find((entry) => entry.messageId === messageId)
  const requestId = message.requestId

  if (requestId !== undefined) {
    for (const entry of entries) {
      if (entry.messageId === messageId) continue
      if (entry.status !== 'pending') continue
      if (entry.message.requestId === requestId) await store.remove(entry.messageId)
    }
  }

  const status =
    existing?.status === 'decided' ? 'decided' : isActionable(message) ? 'pending' : 'info'
  await store.save({
    messageId,
    message,
    enqueuedAt: existing?.enqueuedAt ?? at,
    status,
    ...(existing?.outcome === undefined ? {} : { outcome: existing.outcome }),
    ...(existing?.decidedBy === undefined ? {} : { decidedBy: existing.decidedBy }),
    ...(existing?.decidedAt === undefined ? {} : { decidedAt: existing.decidedAt }),
  })
  return messageId
}

export interface InboxServiceOptions {
  readonly store: InboxStore
  /** The durable approval surface (WP-B); `decide` resolves through it. */
  readonly approvals: ApprovalPort
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
}

/**
 * The read/decision side of the local queue, and the in-app
 * `ApprovalInboxPort`. `decide` never waits: it resolves the durable request,
 * which is what lets a fresh harness step resume (HX1).
 */
export class InboxService implements ApprovalInboxPort {
  private readonly store: InboxStore
  private readonly approvals: ApprovalPort
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(options: InboxServiceOptions) {
    this.store = options.store
    this.approvals = options.approvals
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? newId
  }

  async enqueue(message: NotificationMessage): Promise<void> {
    await putInboxMessage(this.store, message, this.now(), this.idFactory)
  }

  /** Undecided items, oldest first. */
  async pending(): Promise<readonly NotificationMessage[]> {
    const entries = await this.store.list()
    return entries.filter((entry) => entry.status === 'pending').map((entry) => entry.message)
  }

  /**
   * The `ApprovalInboxPort` shape. The minted scoped token is returned by
   * `decideWithResult`; this one exists for callers that only care that the
   * decision was recorded.
   */
  async decide(requestId: string, outcome: InboxOutcome, decidedBy: string): Promise<void> {
    await this.decideWithResult(requestId, outcome, decidedBy)
  }

  /**
   * Resolve the durable request and mark the queue item decided. The returned
   * decision carries the single-use token an approved call needs; the local
   * decision endpoint resumes the run with it.
   */
  async decideWithResult(
    requestId: string,
    outcome: InboxOutcome,
    decidedBy: string,
  ): Promise<ApprovalDecision> {
    const entries = await this.store.list()
    const entry = entries.find(
      (candidate) => candidate.message.requestId === requestId && candidate.status === 'pending',
    )
    if (!entry) {
      const known = entries.some((candidate) => candidate.message.requestId === requestId)
      throw new Error(known ? `inbox_item_already_decided:${requestId}` : `inbox_item_not_found:${requestId}`)
    }
    const decision = await this.approvals.resolve(requestId, outcome, decidedBy)
    await this.store.save({
      ...entry,
      status: 'decided',
      outcome,
      decidedBy,
      decidedAt: this.now(),
    })
    return decision
  }
}
