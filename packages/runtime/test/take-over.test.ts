import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { MIGRATIONS } from '../src/migrations.js'
import {
  SqliteTakeOverStore,
  TakeOverController,
  type TakeOverLeaseRecord,
  type TakeOverStore,
} from '../src/scheduler/take-over.js'
import { RuntimeDatabase } from '../src/sqlite/database.js'

class MemoryTakeOverStore implements TakeOverStore {
  private readonly leases = new Map<string, TakeOverLeaseRecord>()

  read(taskId: string): TakeOverLeaseRecord | null {
    return this.leases.get(taskId) ?? null
  }

  write(lease: TakeOverLeaseRecord): void {
    this.leases.set(lease.taskId, lease)
  }

  clear(taskId: string): void {
    this.leases.delete(taskId)
  }
}

const TASK = 'task_takeover'

describe('HX12 take-over lease', () => {
  test('a single holder owns the workspace and a second acquire is refused', () => {
    const controller = new TakeOverController(new MemoryTakeOverStore())
    const first = controller.acquire(TASK, 'human-a', 1_000, 5_000)
    expect(first.granted).toBe(true)
    if (!first.granted) throw new Error('expected the first acquire to win')
    expect(first.lease).toEqual({
      taskId: TASK,
      holder: 'human-a',
      acquiredAt: 1_000,
      expiresAt: 6_000,
    })

    const second = controller.acquire(TASK, 'human-b', 1_001, 5_000)
    expect(second.granted).toBe(false)
    if (second.granted) throw new Error('expected the second acquire to be refused')
    expect(second.holder).toBe('human-a')
    expect(second.expiresAt).toBe(6_000)
    expect(controller.isHeldBy(TASK, 'human-a', 1_001)).toBe(true)
    expect(controller.isHeldBy(TASK, 'human-b', 1_001)).toBe(false)
  })

  test('release by a non-holder is refused', () => {
    const controller = new TakeOverController(new MemoryTakeOverStore())
    controller.acquire(TASK, 'human-a', 1_000, 5_000)

    expect(controller.release(TASK, 'human-b')).toBe(false)
    expect(controller.current(TASK, 1_000)?.holder).toBe('human-a')
    expect(controller.acquire(TASK, 'human-b', 1_000, 5_000).granted).toBe(false)

    expect(controller.release(TASK, 'human-a')).toBe(true)
    expect(controller.current(TASK, 1_000)).toBeNull()
    expect(controller.acquire(TASK, 'human-b', 1_000, 5_000).granted).toBe(true)
  })

  test('an expired lease is reclaimable', () => {
    const controller = new TakeOverController(new MemoryTakeOverStore())
    const first = controller.acquire(TASK, 'human-a', 1_000, 500)
    expect(first.granted).toBe(true)

    expect(controller.current(TASK, 1_499)?.holder).toBe('human-a')
    expect(controller.acquire(TASK, 'human-b', 1_499, 500).granted).toBe(false)

    const reclaimed = controller.acquire(TASK, 'human-b', 1_500, 500)
    expect(reclaimed.granted).toBe(true)
    if (!reclaimed.granted) throw new Error('expected an expired lease to be reclaimable')
    expect(reclaimed.lease.holder).toBe('human-b')
    expect(reclaimed.lease.expiresAt).toBe(2_000)
    expect(controller.current(TASK, 1_500)?.holder).toBe('human-b')
  })

  test('the lease survives a new store instance over the same SQLite file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-takeover-'))
    const dbPath = join(dir, 'runtime.db')
    const first = new RuntimeDatabase(dbPath, MIGRATIONS, { backup: false })
    try {
      const controller = new TakeOverController(new SqliteTakeOverStore(first))
      expect(controller.acquire(TASK, 'human-a', 1_000, 60_000).granted).toBe(true)
    } finally {
      first.close()
    }

    const second = new RuntimeDatabase(dbPath, MIGRATIONS, { backup: false })
    try {
      // A restart is a brand-new controller and store over the same database.
      const restarted = new TakeOverController(new SqliteTakeOverStore(second))
      const refused = restarted.acquire(TASK, 'human-b', 2_000, 60_000)
      expect(refused.granted).toBe(false)
      if (refused.granted) throw new Error('expected the durable lease to hold')
      expect(refused.holder).toBe('human-a')

      expect(restarted.release(TASK, 'human-b')).toBe(false)
      expect(restarted.release(TASK, 'human-a')).toBe(true)
      expect(restarted.acquire(TASK, 'human-b', 2_000, 60_000).granted).toBe(true)
    } finally {
      second.close()
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows may keep a WAL handle briefly; the temp dir is disposable.
      }
    }
  })

  test('invalid holders and TTLs are rejected instead of granting a broken lease', () => {
    const controller = new TakeOverController(new MemoryTakeOverStore())
    expect(() => controller.acquire(TASK, '', 1_000, 5_000)).toThrow('holder')
    expect(() => controller.acquire(TASK, 'human-a', 1_000, 0)).toThrow('TTL')
    expect(() => controller.acquire(TASK, 'human-a', 1_000, -1)).toThrow('TTL')
    expect(() => controller.acquire(TASK, 'human-a', 1_000, Number.NaN)).toThrow('TTL')
    expect(() => controller.acquire(TASK, 'human-a', Number.NaN, 5_000)).toThrow('time')
    expect(controller.current(TASK, 1_000)).toBeNull()
  })
})
