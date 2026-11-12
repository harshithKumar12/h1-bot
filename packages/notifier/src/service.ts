import type {
  NotificationChannel,
  NotificationDelivery,
  NotificationMessage,
  NotificationPort,
  TaskId,
} from '@h1bot/contracts'
import type { NotificationChannelAdapter } from './channels.js'
import { failureLabel, newId } from './util.js'

/** A delivery plus the routing fields the contract delivery omits. */
export interface DeliveryRecord {
  readonly delivery: NotificationDelivery
  readonly messageId: string
  readonly taskId: TaskId
  readonly requestId?: string
  readonly dedupeKey?: string
}

/**
 * Delivery history and the dedupe ledger. The desktop backs this with the
 * `notifications` table (migration 0009, unique on `dedupe_key`); tests use the
 * in-memory default.
 */
export interface DeliveryStore {
  /**
   * Reserve a dedupe key. Returns false when the key was already claimed, so
   * the message is not delivered a second time.
   */
  claim(dedupeKey: string): boolean | Promise<boolean>
  /** Give the key back when nothing was delivered, so a retry can try again. */
  release(dedupeKey: string): void | Promise<void>
  record(record: DeliveryRecord): void | Promise<void>
  /** Every record, oldest first. */
  list(): readonly DeliveryRecord[] | Promise<readonly DeliveryRecord[]>
}

export class InMemoryDeliveryStore implements DeliveryStore {
  private readonly claimed = new Set<string>()
  private readonly records: DeliveryRecord[] = []

  claim(dedupeKey: string): boolean {
    if (this.claimed.has(dedupeKey)) return false
    this.claimed.add(dedupeKey)
    return true
  }

  release(dedupeKey: string): void {
    this.claimed.delete(dedupeKey)
  }

  record(record: DeliveryRecord): void {
    this.records.push(record)
  }

  list(): readonly DeliveryRecord[] {
    return [...this.records]
  }
}

export interface NotificationServiceOptions {
  readonly channels: readonly NotificationChannelAdapter[]
  readonly store?: DeliveryStore
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
}

/**
 * `NotificationPort` (HX3): fan out one message to every configured channel,
 * dedupe by key, and keep a delivery history. A channel failure is recorded as
 * a failed delivery and never stops the others.
 */
export class NotificationService implements NotificationPort {
  private readonly channels: ReadonlyMap<NotificationChannel, NotificationChannelAdapter>
  private readonly store: DeliveryStore
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(options: NotificationServiceOptions) {
    const channels = new Map<NotificationChannel, NotificationChannelAdapter>()
    for (const channel of options.channels) channels.set(channel.name, channel)
    this.channels = channels
    this.store = options.store ?? new InMemoryDeliveryStore()
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? newId
  }

  async send(
    message: NotificationMessage,
    channels?: readonly NotificationChannel[],
  ): Promise<readonly NotificationDelivery[]> {
    const hasId = typeof message.id === 'string' && message.id !== ''
    const messageId = hasId ? (message.id as string) : this.idFactory('ntf')
    const normalized: NotificationMessage = hasId ? message : { ...message, id: messageId }

    // `dedupeKey ?? id`: a caller that sets a stable key (a reminder, a bundle)
    // gets exactly one delivery per key. A message with neither is not deduped.
    const dedupeKey = message.dedupeKey ?? (hasId ? messageId : undefined)
    const claimed = dedupeKey === undefined ? true : await this.store.claim(dedupeKey)
    if (!claimed) return []

    const requested = channels ?? [...this.channels.keys()]
    const deliveries = await Promise.all(
      requested.map(async (channel): Promise<NotificationDelivery> => {
        const adapter = this.channels.get(channel)
        if (!adapter) {
          return {
            deliveryId: this.idFactory('del'),
            channel,
            messageId,
            ok: false,
            at: this.now(),
            error: 'channel_not_configured',
          }
        }
        try {
          return await adapter.send(normalized)
        } catch (error) {
          return {
            deliveryId: this.idFactory('del'),
            channel,
            messageId,
            ok: false,
            at: this.now(),
            error: `channel_failed:${failureLabel(error)}`,
          }
        }
      }),
    )

    for (const item of deliveries) {
      await this.store.record({
        delivery: item,
        messageId,
        taskId: message.taskId,
        ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
        ...(dedupeKey === undefined ? {} : { dedupeKey }),
      })
    }

    // Nothing reached a channel: release the key so a later attempt is not lost.
    if (dedupeKey !== undefined && deliveries.every((item) => !item.ok)) {
      await this.store.release(dedupeKey)
    }
    return deliveries
  }

  async list(
    filter: { taskId?: TaskId; requestId?: string } = {},
  ): Promise<readonly NotificationDelivery[]> {
    const records = await this.store.list()
    return records
      .filter(
        (record) =>
          (filter.taskId === undefined || record.taskId === filter.taskId) &&
          (filter.requestId === undefined || record.requestId === filter.requestId),
      )
      .map((record) => record.delivery)
  }
}
