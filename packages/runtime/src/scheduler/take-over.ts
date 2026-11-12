import { FatalError } from '@h1bot/contracts'
import type { SqlValue } from '../sqlite/database.js'

/** One human's hold on a task workspace. Times are epoch milliseconds. */
export interface TakeOverLeaseRecord {
  readonly taskId: string
  readonly holder: string
  readonly acquiredAt: number
  readonly expiresAt: number
}

/**
 * Persistence seam for take-over leases. Implementations must survive a
 * process restart; the controller keeps no lease state in memory.
 */
export interface TakeOverStore {
  read(taskId: string): TakeOverLeaseRecord | null
  write(lease: TakeOverLeaseRecord): void
  clear(taskId: string): void
}

export type TakeOverDecision =
  | { readonly granted: true; readonly lease: TakeOverLeaseRecord }
  | { readonly granted: false; readonly holder: string; readonly expiresAt: number }

/** Structural subset of `RuntimeDatabase` the SQLite-backed store uses. */
export interface TakeOverDatabase {
  get<T>(sql: string, params?: readonly SqlValue[]): T | undefined
  run(sql: string, params?: readonly SqlValue[]): number
}

const KEY_PREFIX = 'takeover:'

/**
 * Minimal durable take-over lease (HX12).
 *
 * Handing the workspace to a human must never race: while a live lease exists
 * `acquire` refuses and reports the holder and expiry, so the UI can say who
 * is driving. An expired lease is reclaimable. `release` succeeds only for the
 * holder. All state lives in the injected store.
 */
export class TakeOverController {
  private readonly store: TakeOverStore

  constructor(store: TakeOverStore) {
    this.store = store
  }

  acquire(taskId: string, by: string, now: number, ttlMs: number): TakeOverDecision {
    if (typeof taskId !== 'string' || taskId === '') {
      throw new FatalError('A task id is required for a take-over lease', { code: 'invalid_takeover' })
    }
    if (typeof by !== 'string' || by === '') {
      throw new FatalError('A take-over holder is required', { code: 'invalid_takeover_holder' })
    }
    if (!Number.isFinite(now)) {
      throw new FatalError(`Invalid take-over time: ${String(now)}`, { code: 'invalid_takeover_time' })
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new FatalError(`Take-over TTL must be positive: ${String(ttlMs)}`, {
        code: 'invalid_takeover_ttl',
      })
    }

    const existing = this.store.read(taskId)
    if (existing !== null && existing.expiresAt > now) {
      return { granted: false, holder: existing.holder, expiresAt: existing.expiresAt }
    }

    const lease: TakeOverLeaseRecord = {
      taskId,
      holder: by,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    }
    this.store.write(lease)
    return { granted: true, lease }
  }

  /** Release only when `by` is the recorded holder. */
  release(taskId: string, by: string): boolean {
    const existing = this.store.read(taskId)
    if (existing === null || existing.holder !== by) return false
    this.store.clear(taskId)
    return true
  }

  /** The live lease, or null when absent or expired. */
  current(taskId: string, now: number): TakeOverLeaseRecord | null {
    const lease = this.store.read(taskId)
    if (lease === null || lease.expiresAt <= now) return null
    return lease
  }

  isHeldBy(taskId: string, by: string, now: number): boolean {
    return this.current(taskId, now)?.holder === by
  }
}

/**
 * SQLite-backed store for the desktop app. Reuses the existing `settings`
 * key/value table, so the lease survives a restart without a new migration.
 */
export class SqliteTakeOverStore implements TakeOverStore {
  private readonly db: TakeOverDatabase

  constructor(db: TakeOverDatabase) {
    this.db = db
  }

  read(taskId: string): TakeOverLeaseRecord | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      `${KEY_PREFIX}${taskId}`,
    ])
    if (row === undefined) return null
    try {
      const parsed: unknown = JSON.parse(row.value)
      if (parsed === null || typeof parsed !== 'object') return null
      const record = parsed as Partial<TakeOverLeaseRecord>
      if (
        typeof record.taskId !== 'string' ||
        typeof record.holder !== 'string' ||
        typeof record.acquiredAt !== 'number' ||
        typeof record.expiresAt !== 'number'
      ) {
        return null
      }
      return {
        taskId: record.taskId,
        holder: record.holder,
        acquiredAt: record.acquiredAt,
        expiresAt: record.expiresAt,
      }
    } catch {
      return null
    }
  }

  write(lease: TakeOverLeaseRecord): void {
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [`${KEY_PREFIX}${lease.taskId}`, JSON.stringify(lease), lease.acquiredAt],
    )
  }

  clear(taskId: string): void {
    this.db.run('DELETE FROM settings WHERE key = ?', [`${KEY_PREFIX}${taskId}`])
  }
}
