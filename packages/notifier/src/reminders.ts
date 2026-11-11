import type { ApprovalRequestRecord, NotificationDelivery, NotificationPort } from '@h1bot/contracts'
import type { DecisionAction } from './decision-endpoint.js'
import { buildApprovalNotification } from './approval-notifier.js'

/** How long a human gets before a reminder, and before escalation (HX4). */
export interface ReminderPolicy {
  readonly reminderAfterMs: number
  readonly escalateAfterMs: number
}

export interface DueNotification {
  readonly kind: 'reminder' | 'escalation'
  readonly request: ApprovalRequestRecord
  /** When this stage became due (`createdAt` + threshold). */
  readonly dueAt: number
}

function assertPolicy(policy: ReminderPolicy): void {
  for (const [field, value] of [
    ['reminderAfterMs', policy.reminderAfterMs],
    ['escalateAfterMs', policy.escalateAfterMs],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(`${field} must be a non-negative number`)
    }
  }
  if (policy.escalateAfterMs < policy.reminderAfterMs) {
    throw new TypeError('escalateAfterMs must be >= reminderAfterMs')
  }
}

/**
 * Pure policy: which nudge is due for each open request at `now`.
 *
 * Only the current stage is returned. A tick that first runs after both
 * thresholds sends the escalation (the more urgent one), not a reminder and an
 * escalation back to back. A request that is `escalated` is already past the
 * reminder stage, so it yields the escalation intent; decided and expired
 * requests produce nothing.
 */
export function dueNotifications(
  requests: readonly ApprovalRequestRecord[],
  now: number,
  policy: ReminderPolicy,
): readonly DueNotification[] {
  assertPolicy(policy)
  const due: DueNotification[] = []
  for (const request of requests) {
    if (request.status !== 'pending' && request.status !== 'escalated') continue
    const reminderAt = request.createdAt + policy.reminderAfterMs
    const escalateAt = request.createdAt + policy.escalateAfterMs
    if (request.status === 'escalated' || now >= escalateAt) {
      due.push({ kind: 'escalation', request, dueAt: escalateAt })
    } else if (now >= reminderAt) {
      due.push({ kind: 'reminder', request, dueAt: reminderAt })
    }
  }
  return due
}

/** Stable identity of one nudge, used by the scheduler's sent-set. */
export function intentKey(request: ApprovalRequestRecord, kind: DueNotification['kind']): string {
  return `${request.id}:${kind}`
}

export interface NotificationSchedulerOptions {
  readonly notifications: NotificationPort
  /** Open requests; the runtime passes `() => approvals.list({ status: 'pending' })`. */
  readonly listRequests: () => Promise<readonly ApprovalRequestRecord[]> | readonly ApprovalRequestRecord[]
  readonly decisionUrl: (requestId: string, action: DecisionAction) => string
  readonly policy: ReminderPolicy
  readonly now?: () => number
}

/**
 * Reminder/escalation delivery for durable approvals. There is no timer and no
 * held promise: the runtime calls `tick(now)` from its existing scheduler, and
 * a tick that finds nothing due does nothing.
 */
export class NotificationScheduler {
  private readonly notifications: NotificationPort
  private readonly listRequests: NotificationSchedulerOptions['listRequests']
  private readonly decisionUrl: NotificationSchedulerOptions['decisionUrl']
  private readonly policy: ReminderPolicy
  private readonly now: () => number
  private readonly sent = new Set<string>()

  constructor(options: NotificationSchedulerOptions) {
    assertPolicy(options.policy)
    this.notifications = options.notifications
    this.listRequests = options.listRequests
    this.decisionUrl = options.decisionUrl
    this.policy = options.policy
    this.now = options.now ?? Date.now
  }

  async tick(now: number = this.now()): Promise<readonly NotificationDelivery[]> {
    const requests = await this.listRequests()
    const deliveries: NotificationDelivery[] = []
    for (const intent of dueNotifications(requests, now, this.policy)) {
      const key = intentKey(intent.request, intent.kind)
      if (this.sent.has(key)) continue
      const message = buildApprovalNotification(intent.request, {
        kind: intent.kind,
        decisionUrl: this.decisionUrl,
        now: () => now,
      })
      const result = await this.notifications.send(message)
      // Only remember a nudge that actually reached a channel; a total
      // transport failure is retried on the next tick.
      if (result.some((item) => item.ok)) this.sent.add(key)
      deliveries.push(...result)
    }
    return deliveries
  }
}
