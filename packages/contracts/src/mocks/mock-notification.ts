import type {
  NotificationChannel,
  NotificationDelivery,
  NotificationMessage,
  NotificationPort,
} from '../index.js'

export interface InMemoryNotificationOptions {
  readonly now?: () => number
  readonly channels?: readonly NotificationChannel[]
}

/** Contract mock (HX3): records every delivery for the inbox and tests. */
export class InMemoryNotification implements NotificationPort {
  private readonly now: () => number
  private readonly channels: readonly NotificationChannel[]
  private readonly deliveries: NotificationDelivery[] = []
  private readonly sent = new Map<string, NotificationMessage>()
  private sequence = 0

  constructor(options: InMemoryNotificationOptions = {}) {
    this.now = options.now ?? Date.now
    this.channels = options.channels ?? ['inbox']
  }

  async send(
    message: NotificationMessage,
    channels?: readonly NotificationChannel[],
  ): Promise<readonly NotificationDelivery[]> {
    const messageId = message.id ?? `ntf_${(this.sequence += 1)}`
    this.sent.set(messageId, message)
    const targets = channels ?? this.channels
    return targets.map((channel) => {
      const delivery: NotificationDelivery = {
        deliveryId: `del_${(this.sequence += 1)}`,
        channel,
        messageId,
        ok: true,
        at: this.now(),
      }
      this.deliveries.push(delivery)
      return delivery
    })
  }

  async list(filter: { taskId?: string; requestId?: string } = {}): Promise<readonly NotificationDelivery[]> {
    return this.deliveries.filter((delivery) => {
      const message = this.sent.get(delivery.messageId)
      if (!message) return false
      if (filter.taskId !== undefined && message.taskId !== filter.taskId) return false
      if (filter.requestId !== undefined && message.requestId !== filter.requestId) return false
      return true
    })
  }

  /** Test helper: every message, in send order. */
  messages(): readonly NotificationMessage[] {
    return [...this.sent.values()]
  }
}
