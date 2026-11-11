import type { BotId, TaskId } from '../types/ids.js'

/** Delivery channels for an approval or run notification (HX3). */
export const NOTIFICATION_CHANNELS = ['desktop', 'inbox', 'webhook', 'email'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]

export const NOTIFICATION_KINDS = [
  'approval.request',
  'approval.reminder',
  'approval.escalation',
  'approval.resolved',
  'budget.warning',
  'budget.exceeded',
  'run.paused',
  'run.resumed',
  'run.done',
  'run.failed',
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export type NotificationActionId = 'approve' | 'reject' | 'open'

export interface NotificationAction {
  readonly id: NotificationActionId
  readonly label: string
  /** Authenticated endpoint or deep link that performs the action. */
  readonly url?: string
}

/**
 * The message a human receives (HX3). It carries the tool, the key arguments,
 * the risk summary and explicit Approve/Reject actions. It never carries a
 * secret or a raw model prompt.
 */
export interface NotificationMessage {
  readonly id?: string
  readonly kind: NotificationKind
  readonly taskId: TaskId
  readonly botId: BotId
  readonly title: string
  readonly body: string
  readonly tool?: string
  readonly keyArgs?: Readonly<Record<string, string>>
  readonly riskSummary?: string
  readonly requestId?: string
  readonly actions: readonly NotificationAction[]
  readonly createdAt: number
  /** Stable key so a retry/reminder never duplicates a message. */
  readonly dedupeKey?: string
}

export interface NotificationDelivery {
  readonly deliveryId: string
  readonly channel: NotificationChannel
  readonly messageId: string
  readonly ok: boolean
  readonly at: number
  readonly error?: string
}

export interface NotificationPort {
  send(
    message: NotificationMessage,
    channels?: readonly NotificationChannel[],
  ): Promise<readonly NotificationDelivery[]>
  /** Delivery history, newest last. */
  list(filter?: { taskId?: TaskId; requestId?: string }): Promise<readonly NotificationDelivery[]>
}

/**
 * The in-app approval inbox is a queue with an authenticated decision call
 * (HX3). It is the local, offline-capable channel; a phone approval needs the
 * cloud relay described in `apps/api/docs/APPROVAL-RELAY.md`.
 */
export interface ApprovalInboxPort {
  enqueue(message: NotificationMessage): Promise<void>
  pending(): Promise<readonly NotificationMessage[]>
  decide(requestId: string, outcome: 'approved' | 'rejected', decidedBy: string): Promise<void>
}
