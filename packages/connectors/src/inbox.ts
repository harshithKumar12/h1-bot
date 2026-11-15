import { ConnectorError } from './errors.js'
import type { Nudge, NudgeRecord, NudgeStatus } from './types.js'
import { boundedBody, boundedTitle, nudgeIdFor } from './util.js'

/** Persistence for the in-app inbox. The desktop can back this with a table. */
export interface NudgeStore {
  save(record: NudgeRecord): void | Promise<void>
  remove(nudgeId: string): void | Promise<void>
  list(): readonly NudgeRecord[] | Promise<readonly NudgeRecord[]>
}

export class InMemoryNudgeStore implements NudgeStore {
  private readonly records = new Map<string, NudgeRecord>()

  save(record: NudgeRecord): void {
    this.records.set(record.id, record)
  }

  remove(nudgeId: string): void {
    this.records.delete(nudgeId)
  }

  list(): readonly NudgeRecord[] {
    return [...this.records.values()]
  }
}

export const MAX_NUDGES_PER_CONNECTOR = 500

export interface NudgeInboxOptions {
  readonly store?: NudgeStore
  readonly now?: () => number
  readonly maxPerConnector?: number
}

export interface NudgeFilter {
  readonly status?: NudgeStatus | readonly NudgeStatus[]
  readonly connectorId?: string
  readonly since?: number
  readonly limit?: number
}

const TERMINAL: ReadonlySet<NudgeStatus> = new Set(['read', 'dismissed', 'acted', 'rejected'])

/**
 * The in-app inbox: every nudge is recorded here, quiet hours or not. It also
 * enforces the second dedupe layer (one record per `dedupeKey`) so a duplicate
 * that slipped past the ledger cannot grow the list.
 */
export class NudgeInbox {
  private readonly store: NudgeStore
  private readonly now: () => number
  private readonly maxPerConnector: number

  constructor(options: NudgeInboxOptions = {}) {
    this.store = options.store ?? new InMemoryNudgeStore()
    this.now = options.now ?? Date.now
    this.maxPerConnector = options.maxPerConnector ?? MAX_NUDGES_PER_CONNECTOR
    if (!Number.isInteger(this.maxPerConnector) || this.maxPerConnector <= 0) {
      throw new ConnectorError('invalid_config', 'maxPerConnector must be a positive integer')
    }
  }

  async put(nudge: Nudge): Promise<{ readonly record: NudgeRecord; readonly duplicate: boolean }> {
    const title = boundedTitle(nudge.title)
    const body = boundedBody(nudge.body)
    if (title === undefined || body === undefined) {
      throw new ConnectorError('invalid_config', 'A nudge needs a non-empty bounded title and body')
    }
    const id = nudge.id.trim() === '' ? nudgeIdFor(nudge.dedupeKey) : nudge.id

    const existing = (await this.store.list()).find((record) => record.dedupeKey === nudge.dedupeKey)
    if (existing !== undefined) return { record: existing, duplicate: true }

    const record: NudgeRecord = Object.freeze({
      ...nudge,
      id,
      title,
      body,
      status: 'unread',
    })
    await this.store.save(record)
    await this.evictIfNeeded(nudge.connectorId)
    return { record, duplicate: false }
  }

  async get(nudgeId: string): Promise<NudgeRecord | null> {
    return (await this.store.list()).find((record) => record.id === nudgeId) ?? null
  }

  /** Newest first, which is the order an inbox shows. */
  async list(filter: NudgeFilter = {}): Promise<readonly NudgeRecord[]> {
    const statuses =
      filter.status === undefined
        ? undefined
        : Array.isArray(filter.status)
          ? filter.status
          : [filter.status as NudgeStatus]
    const records = (await this.store.list())
      .filter((record) => filter.connectorId === undefined || record.connectorId === filter.connectorId)
      .filter((record) => statuses === undefined || statuses.includes(record.status))
      .filter((record) => filter.since === undefined || record.createdAt >= filter.since)
      .toSorted((left, right) => right.createdAt - left.createdAt)
    return filter.limit === undefined ? records : records.slice(0, Math.max(0, filter.limit))
  }

  async unreadCount(connectorId?: string): Promise<number> {
    return (await this.list({ status: 'unread', ...(connectorId === undefined ? {} : { connectorId }) }))
      .length
  }

  /** Held notifications: unread and never handed to the notifier, oldest first. */
  async heldNotifications(): Promise<readonly NudgeRecord[]> {
    return (await this.store.list())
      .filter((record) => record.status === 'unread' && record.notifiedAt === undefined)
      .toSorted((left, right) => left.createdAt - right.createdAt)
  }

  async markRead(nudgeId: string, at: number = this.now()): Promise<NudgeRecord> {
    return this.update(nudgeId, (record) => ({ ...record, status: 'read', readAt: at }))
  }

  async markNotified(nudgeId: string, at: number = this.now()): Promise<NudgeRecord> {
    return this.update(nudgeId, (record) => ({ ...record, notifiedAt: at }))
  }

  async dismiss(nudgeId: string, at: number = this.now()): Promise<NudgeRecord> {
    return this.update(nudgeId, (record) => ({ ...record, status: 'dismissed', dismissedAt: at }))
  }

  /** A refused or expired approval. It never means the action ran. */
  async markRejected(
    nudgeId: string,
    decidedBy: string,
    at: number = this.now(),
  ): Promise<NudgeRecord> {
    return this.update(nudgeId, (record) => ({
      ...record,
      status: 'rejected',
      decidedAt: at,
      decidedBy,
    }))
  }

  async markActed(nudgeId: string, decidedBy: string, at: number = this.now()): Promise<NudgeRecord> {
    return this.update(nudgeId, (record) => ({
      ...record,
      status: 'acted',
      decidedAt: at,
      decidedBy,
    }))
  }

  private async update(
    nudgeId: string,
    change: (record: NudgeRecord) => NudgeRecord,
  ): Promise<NudgeRecord> {
    const records = await this.store.list()
    const existing = records.find((record) => record.id === nudgeId)
    if (existing === undefined) {
      throw new ConnectorError('unknown_nudge', 'No nudge with that id is in the inbox', {
        nudgeId: nudgeId.slice(0, 128),
      })
    }
    const updated = Object.freeze(change(existing))
    await this.store.save(updated)
    return updated
  }

  /**
   * Keep one connector's history bounded. Terminal rows go first (oldest first);
   * if a burst produced only unread rows, the oldest unread row is dropped so the
   * cap is still hard.
   */
  private async evictIfNeeded(connectorId: string): Promise<void> {
    const mine = (await this.store.list())
      .filter((record) => record.connectorId === connectorId)
      .toSorted((left, right) => left.createdAt - right.createdAt)
    let excess = mine.length - this.maxPerConnector
    if (excess <= 0) return
    for (const record of mine) {
      if (excess <= 0) break
      if (!TERMINAL.has(record.status)) continue
      await this.store.remove(record.id)
      excess -= 1
    }
    for (const record of mine) {
      if (excess <= 0) break
      if (TERMINAL.has(record.status)) continue
      await this.store.remove(record.id)
      excess -= 1
    }
  }
}
