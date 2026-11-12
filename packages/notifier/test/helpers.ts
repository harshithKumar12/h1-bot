import type {
  ApprovalRequestRecord,
  NotificationChannel,
  NotificationDelivery,
  NotificationMessage,
} from '@h1bot/contracts'
import type { NotificationChannelAdapter } from '../src/channels.js'

export function requestRecord(
  overrides: Partial<ApprovalRequestRecord> = {},
): ApprovalRequestRecord {
  return {
    id: 'apr_1',
    taskId: 'task_1',
    botId: 'bot_1',
    tool: 'email.send',
    args: { host: 'mail.example.test', recipient: 'ada@example.test', path: '/outbox' },
    argsHash: 'hash_1',
    tier: 'tier2',
    riskSummary: 'customer message',
    proposedOutcome: 'Send the draft reply to Ada',
    reason: 'customer message outside a standing approval',
    status: 'pending',
    mandatory: false,
    createdAt: 1_000,
    expiresAt: 61_000,
    escalationLevel: 0,
    idempotencyKey: 'idem_1',
    ...overrides,
  }
}

export function sampleMessage(overrides: Partial<NotificationMessage> = {}): NotificationMessage {
  return {
    kind: 'approval.request',
    taskId: 'task_1',
    botId: 'bot_1',
    title: 'Approval needed: email.send',
    body: 'The bot paused and needs your approval before it continues.',
    tool: 'email.send',
    keyArgs: { host: 'mail.example.test' },
    riskSummary: 'tier2 — customer message',
    requestId: 'apr_1',
    actions: [
      { id: 'approve', label: 'Approve', url: 'http://127.0.0.1:9999/decision?action=approve' },
      { id: 'reject', label: 'Reject', url: 'http://127.0.0.1:9999/decision?action=reject' },
    ],
    createdAt: 2_000,
    ...overrides,
  }
}

/** A channel that records what it was asked to deliver. */
export class RecordingChannel implements NotificationChannelAdapter {
  readonly name: NotificationChannel
  readonly messages: NotificationMessage[] = []
  private sequence = 0
  failWith?: Error

  constructor(name: NotificationChannel = 'inbox') {
    this.name = name
  }

  async send(message: NotificationMessage): Promise<NotificationDelivery> {
    if (this.failWith) throw this.failWith
    this.messages.push(message)
    this.sequence += 1
    return {
      deliveryId: `del_${this.sequence}`,
      channel: this.name,
      messageId: message.id ?? `ntf_${this.sequence}`,
      ok: true,
      at: 0,
    }
  }
}
