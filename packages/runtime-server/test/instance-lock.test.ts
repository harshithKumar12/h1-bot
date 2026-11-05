import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { InstanceLock, InstanceLockedError, inspectLock, type LockRecord } from '../src/index.js'

function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-lock-'))
  return join(dir, 'local-server.lock')
}

function record(overrides: Partial<LockRecord> = {}): LockRecord {
  return {
    pid: 999_999,
    host: 'test-host',
    startedAt: 1_000,
    heartbeatAt: 1_000,
    expiresAt: 2_000,
    version: 'test',
    port: null,
    ...overrides,
  }
}

function writeLock(path: string, value: LockRecord | string): void {
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
}

describe('InstanceLock (R11)', () => {
  test('takes the lock, records a lease and releases only its own file', () => {
    const path = lockPath()
    let now = 1_000
    const lock = InstanceLock.acquire({
      path,
      now: () => now,
      ttlMs: 500,
      pid: 42,
      host: 'test-host',
      version: '1.2.3',
      isAlive: () => true,
    })

    expect(lock.record.pid).toBe(42)
    expect(lock.record.port).toBeNull()
    expect(lock.isLeaseValid()).toBe(true)

    now = 1_100
    lock.setPort(51234)
    expect(lock.record.port).toBe(51234)
    expect(lock.record.expiresAt).toBe(1_600)
    expect(inspectLock(path, { now: () => now, isAlive: () => true }).locked).toBe(true)

    lock.release()
    expect(() => readFileSync(path, 'utf8')).toThrow()
    // Releasing twice is harmless.
    lock.release()
  })

  test('refuses a second live instance on this machine', () => {
    const path = lockPath()
    const now = 1_000
    const first = InstanceLock.acquire({
      path,
      now: () => now,
      ttlMs: 500,
      pid: 42,
      host: 'test-host',
      isAlive: () => true,
    })
    expect(first.record.pid).toBe(42)

    let error: unknown
    try {
      InstanceLock.acquire({
        path,
        now: () => now,
        ttlMs: 500,
        pid: 43,
        host: 'test-host',
        isAlive: () => true,
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(InstanceLockedError)
    expect((error as InstanceLockedError).record.pid).toBe(42)
    expect((error as Error).message).toContain('already running')
  })

  test('takes over a lock whose owner process died', () => {
    const path = lockPath()
    const now = 10_000
    writeLock(path, record({ pid: 999_999, expiresAt: now + 5_000 }))

    const lock = InstanceLock.acquire({
      path,
      now: () => now,
      ttlMs: 500,
      pid: 43,
      host: 'test-host',
      isAlive: () => false,
    })
    expect(lock.record.pid).toBe(43)
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(43)
  })

  test('takes over an expired lease even when the owner looks alive', () => {
    const path = lockPath()
    const now = 10_000
    writeLock(path, record({ expiresAt: now - 1 }))

    const lock = InstanceLock.acquire({
      path,
      now: () => now,
      ttlMs: 500,
      pid: 43,
      host: 'test-host',
      isAlive: () => true,
    })
    expect(lock.record.pid).toBe(43)
  })

  test('recovers an unreadable lock file', () => {
    const path = lockPath()
    writeLock(path, '{"pid": "not a number"')
    const lock = InstanceLock.acquire({
      path,
      now: () => 1_000,
      ttlMs: 500,
      pid: 44,
      host: 'test-host',
      isAlive: () => true,
    })
    expect(lock.record.pid).toBe(44)
    expect(inspectLock(path, { now: () => 1_000 }).record?.pid).toBe(44)
  })

  test('never steals a live lease owned by another machine', () => {
    const path = lockPath()
    const now = 10_000
    writeLock(path, record({ host: 'other-host', pid: 7, expiresAt: now + 5_000 }))

    expect(() =>
      InstanceLock.acquire({
        path,
        now: () => now,
        ttlMs: 500,
        pid: 44,
        host: 'test-host',
        isAlive: () => false,
      }),
    ).toThrow(InstanceLockedError)
  })

  test('does not delete a lock another process replaced', () => {
    const path = lockPath()
    const lock = InstanceLock.acquire({
      path,
      now: () => 1_000,
      ttlMs: 500,
      pid: 45,
      host: 'test-host',
      isAlive: () => true,
    })
    writeLock(path, record({ pid: 46, host: 'test-host', expiresAt: 99_000 }))
    lock.release()
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(46)
    rmSync(dirname(path), { recursive: true, force: true })
  })
})

describe('inspectLock (diagnostics only)', () => {
  test('reports a missing lock as neither locked nor stale', () => {
    expect(inspectLock(lockPath())).toEqual({ locked: false, stale: false, record: null })
  })

  test('reports corruption as locked and stale without inventing a record', () => {
    const path = lockPath()
    writeLock(path, 'not json')
    expect(inspectLock(path)).toEqual({ locked: true, stale: true, record: null })
  })

  test('marks a dead owner stale and a live owner locked', () => {
    const path = lockPath()
    writeLock(path, record({ host: hostname(), expiresAt: 50_000, pid: 123 }))
    expect(inspectLock(path, { now: () => 1_000, isAlive: () => false }).stale).toBe(true)
    expect(inspectLock(path, { now: () => 1_000, isAlive: () => true }).locked).toBe(true)
  })
})
