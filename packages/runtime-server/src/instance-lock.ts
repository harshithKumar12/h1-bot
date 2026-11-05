import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname } from 'node:path'

/**
 * Single-instance control (R11) with lease ownership and stale-process
 * recovery (R12/R13).
 *
 * The lock is one JSON file created with `O_EXCL`. It records the owning pid,
 * host, port and a lease deadline. A second process either refuses to start
 * (owner alive, lease valid) or takes the lock over (owner dead, lease expired,
 * corrupt file), which is exactly what a crash leaves behind.
 */
export interface LockRecord {
  readonly pid: number
  readonly host: string
  readonly startedAt: number
  readonly heartbeatAt: number
  readonly expiresAt: number
  readonly version: string
  readonly port: number | null
}

export interface LockStatus {
  readonly locked: boolean
  readonly stale: boolean
  readonly record: LockRecord | null
}

export class InstanceLockedError extends Error {
  readonly record: LockRecord

  constructor(record: LockRecord) {
    super(
      `H1BOT is already running in this account (pid ${record.pid}${record.port === null ? '' : `, port ${record.port}`}).`,
    )
    this.name = 'InstanceLockedError'
    this.record = record
  }
}

export interface InstanceLockOptions {
  readonly path: string
  readonly ttlMs?: number
  readonly now?: () => number
  readonly version?: string
  readonly pid?: number
  readonly host?: string
  /** Injected liveness probe so tests can simulate a dead pid. */
  readonly isAlive?: (pid: number) => boolean
}

const DEFAULT_TTL_MS = 30_000

export function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function isLockRecord(value: unknown): value is LockRecord {
  if (value === null || typeof value !== 'object') return false
  const record = value as Partial<LockRecord>
  return (
    Number.isInteger(record.pid) &&
    typeof record.host === 'string' &&
    Number.isFinite(record.startedAt) &&
    Number.isFinite(record.heartbeatAt) &&
    Number.isFinite(record.expiresAt) &&
    typeof record.version === 'string' &&
    (record.port === null || Number.isInteger(record.port))
  )
}

export class InstanceLock {
  readonly path: string
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly pid: number
  private readonly host: string
  private readonly version: string
  private current: LockRecord
  private released = false

  private constructor(options: InstanceLockOptions, record: LockRecord) {
    this.path = options.path
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.now = options.now ?? Date.now
    this.pid = record.pid
    this.host = record.host
    this.version = record.version
    this.current = record
  }

  /** Take the lock or throw `InstanceLockedError`. Recovers a stale lock. */
  static acquire(options: InstanceLockOptions): InstanceLock {
    const now = options.now ?? Date.now
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    const pid = options.pid ?? process.pid
    const host = options.host ?? hostname()
    const isAlive = options.isAlive ?? defaultIsAlive
    mkdirSync(dirname(options.path), { recursive: true })

    const makeRecord = (port: number | null = null): LockRecord => ({
      pid,
      host,
      startedAt: now(),
      heartbeatAt: now(),
      expiresAt: now() + ttlMs,
      version: options.version ?? '0.0.0',
      port,
    })

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = openSync(options.path, 'wx', 0o600)
        try {
          const record = makeRecord()
          writeFileSync(fd, JSON.stringify(record))
          return new InstanceLock(options, record)
        } finally {
          closeSync(fd)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }

      const existing = readLockRecord(options.path)
      if (existing !== null && isLockRecord(existing)) {
        const sameHost = existing.host === host
        const alive = sameHost ? isAlive(existing.pid) : true
        const leaseValid = existing.expiresAt > now()
        if (sameHost && alive && leaseValid) throw new InstanceLockedError(existing)
        if (!sameHost && leaseValid) {
          // Another machine sharing this data dir: never steal a live lease.
          throw new InstanceLockedError(existing)
        }
      }
      // Dead owner, expired lease or unreadable lock: remove and retry once.
      rmSync(options.path, { force: true })
    }
    throw new Error('Could not acquire the H1BOT instance lock')
  }

  get record(): LockRecord {
    return this.current
  }

  /** Renew the lease; called on a timer by the running server. */
  heartbeat(port?: number | null): void {
    if (this.released) return
    const now = this.now()
    this.current = {
      ...this.current,
      heartbeatAt: now,
      expiresAt: now + this.ttlMs,
      port: port === undefined ? this.current.port : port,
    }
    this.write()
  }

  setPort(port: number): void {
    this.heartbeat(port)
  }

  /** True for tests and diagnostics: is the lease still valid? */
  isLeaseValid(): boolean {
    return !this.released && this.current.expiresAt > this.now()
  }

  release(): void {
    if (this.released) return
    this.released = true
    // Only remove the lock if it still belongs to this process.
    const existing = readLockRecord(this.path)
    if (isLockRecord(existing) && existing.pid === this.pid && existing.host === this.host) {
      rmSync(this.path, { force: true })
    }
  }

  private write(): void {
    const temporary = `${this.path}.${this.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(this.current), { mode: 0o600 })
    renameSync(temporary, this.path)
  }
}

function readLockRecord(path: string): unknown {
  try {
    const text = readFileSync(path, 'utf8')
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** Diagnostics only: never includes a token (the lock never stores one). */
export function inspectLock(path: string, options: { now?: () => number; isAlive?: (pid: number) => boolean } = {}): LockStatus {
  const now = options.now ?? Date.now
  const isAlive = options.isAlive ?? defaultIsAlive
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch (error) {
    // A missing file is a clean state; an unreadable one is stale and must be recovered.
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    return { locked: !missing, stale: !missing, record: null }
  }
  if (!isLockRecord(raw)) {
    return { locked: true, stale: true, record: null }
  }
  const alive = raw.host === hostname() ? isAlive(raw.pid) : true
  const stale = !alive || raw.expiresAt <= now()
  return { locked: !stale, stale, record: raw }
}
