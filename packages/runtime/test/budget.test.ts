import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { DurableBudgetStore } from '../src/budgets/durable-budget.js'
import { MIGRATIONS } from '../src/migrations.js'
import { RuntimeDatabase } from '../src/sqlite/database.js'

const RUN = 'run_budget'
const BASE = 1_000

interface Clock {
  t: number
}

async function withStore(fn: (store: DurableBudgetStore, clock: Clock) => Promise<void>): Promise<void> {
  const clock: Clock = { t: BASE }
  const db = new RuntimeDatabase(':memory:', MIGRATIONS, { backup: false })
  try {
    await fn(new DurableBudgetStore(db, { now: () => clock.t }), clock)
  } finally {
    db.close()
  }
}

describe('HX12 durable budget ledger', () => {
  test('maxToolCalls stops the run', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxToolCalls: 5 }, clock.t)
      await store.consume(RUN, { toolCalls: 4 })
      expect((await store.check(RUN)).decision).toBe('ok')

      await store.consume(RUN, { toolCalls: 1 })
      const verdict = await store.check(RUN)
      expect(verdict.decision).toBe('exceeded')
      if (verdict.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(verdict.limit).toBe('maxToolCalls')
      expect(verdict.used).toBe(5)
      expect(verdict.limitValue).toBe(5)
      expect(verdict.usage.toolCalls).toBe(5)
    })
  })

  test('maxTokens stops the run', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 100 }, clock.t)
      await store.consume(RUN, { tokens: 99 })
      expect((await store.check(RUN)).decision).toBe('ok')
      await store.consume(RUN, { tokens: 1 })

      const verdict = await store.check(RUN)
      expect(verdict.decision).toBe('exceeded')
      if (verdict.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(verdict.limit).toBe('maxTokens')
      expect(verdict.used).toBe(100)
    })
  })

  test('maxCostUsd stops the run', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxCostUsd: 0.5 }, clock.t)
      await store.consume(RUN, { costUsd: 0.25 })
      await store.consume(RUN, { costUsd: 0.2 })
      expect((await store.check(RUN)).decision).toBe('ok')
      await store.consume(RUN, { costUsd: 0.05 })

      const verdict = await store.check(RUN)
      expect(verdict.decision).toBe('exceeded')
      if (verdict.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(verdict.limit).toBe('maxCostUsd')
      expect(verdict.used).toBeCloseTo(0.5)
    })
  })

  test('maxWallClockMs is derived from the fake clock, not consumed', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxWallClockMs: 1_000 }, clock.t)
      clock.t = BASE + 999
      const ok = await store.check(RUN)
      expect(ok.decision).toBe('ok')
      if (ok.decision !== 'ok') throw new Error('expected ok')
      expect(ok.usage.wallClockMs).toBe(999)
      expect(ok.remaining.wallClockMs).toBe(1)

      clock.t = BASE + 1_000
      const verdict = await store.check(RUN)
      expect(verdict.decision).toBe('exceeded')
      if (verdict.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(verdict.limit).toBe('maxWallClockMs')
      expect(verdict.used).toBe(1_000)
    })
  })

  test('a startedAt in the past can already exceed the wall clock', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxWallClockMs: 100 }, BASE - 5_000)
      clock.t = BASE
      const verdict = await store.check(RUN)
      expect(verdict.decision).toBe('exceeded')
      if (verdict.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(verdict.limit).toBe('maxWallClockMs')
      expect(verdict.used).toBe(5_000)
    })
  })

  test('check happens before the step: a 50-step loop stops at 5 and never runs step 6', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxToolCalls: 5 }, clock.t)
      const ran: number[] = []
      for (let step = 1; step <= 50; step += 1) {
        const verdict = await store.check(RUN)
        if (verdict.decision === 'exceeded') {
          expect(verdict.limit).toBe('maxToolCalls')
          break
        }
        ran.push(step)
        await store.consume(RUN, { toolCalls: 1 })
      }
      expect(ran).toEqual([1, 2, 3, 4, 5])
      expect((await store.usage(RUN)).toolCalls).toBe(5)
    })
  })

  test('pending usage is included without mutating the ledger', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 10 }, clock.t)
      await store.consume(RUN, { tokens: 6 })

      const projected = await store.check(RUN, { tokens: 4 })
      expect(projected.decision).toBe('exceeded')
      if (projected.decision !== 'exceeded') throw new Error('expected exceeded')
      expect(projected.used).toBe(10)
      // check never writes: the real usage is still 6.
      expect((await store.usage(RUN)).tokens).toBe(6)
      expect((await store.check(RUN)).decision).toBe('ok')
    })
  })

  test('a restart over the same db file keeps usage and still stops a runaway loop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-budget-'))
    const dbPath = join(dir, 'runtime.db')
    const clock: Clock = { t: BASE }
    const first = new RuntimeDatabase(dbPath, MIGRATIONS, { backup: false })
    try {
      const store = new DurableBudgetStore(first, { now: () => clock.t })
      await store.configure(RUN, { maxToolCalls: 5 }, clock.t)
      for (let step = 0; step < 5; step += 1) await store.consume(RUN, { toolCalls: 1 })
    } finally {
      first.close()
    }

    const second = new RuntimeDatabase(dbPath, MIGRATIONS, { backup: false })
    try {
      const restarted = new DurableBudgetStore(second, { now: () => clock.t })
      expect((await restarted.usage(RUN)).toolCalls).toBe(5)
      expect((await restarted.limits(RUN)).maxToolCalls).toBe(5)
      const verdict = await restarted.check(RUN)
      expect(verdict.decision).toBe('exceeded')

      let ran = 0
      for (let step = 0; step < 5; step += 1) {
        if ((await restarted.check(RUN)).decision === 'exceeded') break
        ran += 1
        await restarted.consume(RUN, { toolCalls: 1 })
      }
      expect(ran).toBe(0)
    } finally {
      second.close()
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows may keep a WAL handle briefly; the temp dir is disposable.
      }
    }
  })

  test('a failed step consumes nothing, so a retry cannot double-consume', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 100 }, clock.t)
      const runStep = async (fail: boolean): Promise<void> => {
        if (fail) throw new Error('step failed')
        await store.consume(RUN, { tokens: 10, toolCalls: 1 })
      }

      await expect(runStep(true)).rejects.toThrow('step failed')
      expect((await store.usage(RUN)).tokens ?? 0).toBe(0)

      await runStep(false)
      expect((await store.usage(RUN)).tokens).toBe(10)

      await expect(runStep(true)).rejects.toThrow('step failed')
      expect((await store.usage(RUN)).tokens).toBe(10)
      expect((await store.usage(RUN)).toolCalls).toBe(1)
    })
  })

  test('negative, NaN, infinite and fractional deltas are rejected and change nothing', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 100 }, clock.t)
      await store.consume(RUN, { tokens: 3 })

      await expect(store.consume(RUN, { tokens: -1 })).rejects.toThrow('Invalid budget delta')
      await expect(store.consume(RUN, { tokens: Number.NaN })).rejects.toThrow('Invalid budget delta')
      await expect(store.consume(RUN, { toolCalls: -5 })).rejects.toThrow('Invalid budget delta')
      await expect(store.consume(RUN, { costUsd: Number.POSITIVE_INFINITY })).rejects.toThrow(
        'Invalid budget delta',
      )
      await expect(store.consume(RUN, { toolCalls: 1.5 })).rejects.toThrow('Invalid budget delta')

      expect((await store.usage(RUN)).tokens).toBe(3)
      expect((await store.usage(RUN)).toolCalls ?? 0).toBe(0)
    })
  })

  test('consume returns the updated usage', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 100 }, clock.t)
      expect(await store.consume(RUN, { tokens: 3, costUsd: 0.25, toolCalls: 1 })).toEqual({
        tokens: 3,
        costUsd: 0.25,
        toolCalls: 1,
      })
      expect(await store.consume(RUN, { tokens: 2, toolCalls: 1 })).toEqual({
        tokens: 5,
        costUsd: 0.25,
        toolCalls: 2,
      })
    })
  })

  test('the first offending limit is deterministic', async () => {
    await withStore(async (store, clock) => {
      await store.configure(
        RUN,
        { maxToolCalls: 1, maxTokens: 1, maxCostUsd: 1, maxWallClockMs: 1 },
        clock.t,
      )
      await store.consume(RUN, { toolCalls: 1, tokens: 1, costUsd: 1 })
      clock.t = BASE + 10

      const names: string[] = []
      const record = async (): Promise<void> => {
        const verdict = await store.check(RUN)
        expect(verdict.decision).toBe('exceeded')
        if (verdict.decision === 'exceeded') names.push(verdict.limit)
      }

      await record()
      await store.configure(RUN, { maxTokens: 1, maxCostUsd: 1, maxWallClockMs: 1 })
      await record()
      await store.configure(RUN, { maxCostUsd: 1, maxWallClockMs: 1 })
      await record()
      await store.configure(RUN, { maxWallClockMs: 1 })
      await record()
      expect(names).toEqual(['maxToolCalls', 'maxTokens', 'maxCostUsd', 'maxWallClockMs'])
    })
  })

  test('configure keeps the earlier startedAt and never lowers usage', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxTokens: 10 }, BASE - 500)
      await store.consume(RUN, { tokens: 7 })

      clock.t = BASE
      await store.configure(RUN, { maxTokens: 20 }, BASE)
      expect((await store.usage(RUN)).tokens).toBe(7)
      expect((await store.usage(RUN)).wallClockMs).toBe(500)
      expect((await store.limits(RUN)).maxTokens).toBe(20)
    })
  })

  test('a missing row means no limits', async () => {
    await withStore(async (store) => {
      expect(await store.limits('run_absent')).toEqual({})
      expect(await store.usage('run_absent')).toEqual({})
      const verdict = await store.check('run_absent')
      expect(verdict.decision).toBe('ok')
      if (verdict.decision !== 'ok') throw new Error('expected ok')
      expect(verdict.usage).toEqual({})
      expect(verdict.remaining).toEqual({})
      expect(await store.consume('run_absent', { tokens: 2 })).toEqual({ tokens: 2 })
      expect(await store.limits('run_absent')).toEqual({})
    })
  })

  test('stop is reported by isStopped, never faked as a budget breach', async () => {
    await withStore(async (store, clock) => {
      await store.configure(RUN, { maxToolCalls: 10 }, clock.t)
      store.stop(RUN, 'takeover:human-a')
      expect(store.isStopped(RUN)).toBe(true)
      expect(store.stopReason(RUN)).toBe('takeover:human-a')
      expect((await store.check(RUN)).decision).toBe('ok')
      expect(store.isStopped('run_absent')).toBe(false)
    })
  })
})
