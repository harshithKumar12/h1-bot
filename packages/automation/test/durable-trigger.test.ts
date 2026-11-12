import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { TriggerEvent } from '@h1bot/contracts'
import {
  DurableTriggerRouter,
  InMemoryTriggerDedupeStore,
  SqliteTriggerDedupeStore,
  type TriggerRunnerAdapter,
  type TriggerSignalInput,
  type TriggerSignalResult,
  type TriggerStartInput,
  type TriggerStartResult,
} from '../src/index.js'

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)

/**
 * `bun:sqlite` on Windows keeps a handle until unreferenced statements are
 * collected; force a collection so the temp directory can be removed now.
 */
function cleanup(dir: string): void {
  Bun.gc(true)
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
}

/** Fake clock: events only move when a test says so. */
function makeClock(start = NOW): { now: () => number; advance: (ms?: number) => number } {
  let value = start
  return {
    now: () => value,
    advance: (ms = 1) => (value += ms),
  }
}

function event(overrides: Partial<TriggerEvent> = {}): TriggerEvent {
  return {
    source: 'webhook',
    eventId: 'evt_1',
    occurredAt: NOW,
    botId: 'bot_1',
    ...overrides,
  }
}

class FakeRunner implements TriggerRunnerAdapter {
  readonly starts: TriggerStartInput[] = []
  readonly signals: TriggerSignalInput[] = []
  start: (input: TriggerStartInput) => Promise<TriggerStartResult> = async () => ({
    kind: 'started',
    taskId: 'task_new',
    runId: 'run_1',
  })
  signal: (input: TriggerSignalInput) => Promise<TriggerSignalResult> = async () => ({
    kind: 'signaled',
    runId: 'run_waiting',
  })

  async startRun(input: TriggerStartInput): Promise<TriggerStartResult> {
    this.starts.push(input)
    return this.start(input)
  }

  async signalRun(input: TriggerSignalInput): Promise<TriggerSignalResult> {
    this.signals.push(input)
    return this.signal(input)
  }
}

class FailingRecordStore extends InMemoryTriggerDedupeStore {
  override record(): void {
    throw new Error('disk full')
  }
}

describe('durable trigger routing', () => {
  test('the same event twice starts one run and reports the second as a duplicate', async () => {
    const clock = makeClock()
    const runner = new FakeRunner()
    const router = new DurableTriggerRouter({
      store: new InMemoryTriggerDedupeStore(),
      runner,
      now: clock.now,
    })

    const first = await router.signal(event())
    expect(first).toEqual({ kind: 'started', taskId: 'task_new', runId: 'run_1' })

    clock.advance(5_000)
    const second = await router.signal(event())
    expect(second).toEqual({
      kind: 'duplicate',
      eventKey: 'webhook:evt_1',
      taskId: 'task_new',
      runId: 'run_1',
    })
    expect(runner.starts).toHaveLength(1)
    expect(runner.signals).toHaveLength(0)
  })

  test('a caller-supplied dedupe key wins over the natural key', async () => {
    const runner = new FakeRunner()
    const router = new DurableTriggerRouter({
      store: new InMemoryTriggerDedupeStore(),
      runner,
      now: makeClock().now,
    })

    await router.signal(event({ dedupeKey: 'github:delivery-7' }))
    const duplicate = await router.signal(event({ eventId: 'evt_2', dedupeKey: 'github:delivery-7' }))
    expect(duplicate).toMatchObject({ kind: 'duplicate', eventKey: 'github:delivery-7', runId: 'run_1' })
    expect(runner.starts).toHaveLength(1)
  })

  test('the duplicate carries the original run id, not a fresh one', async () => {
    const runner = new FakeRunner()
    let started = 0
    runner.start = async () => {
      started += 1
      return { kind: 'started', taskId: `task_${started}`, runId: `run_${started}` }
    }
    const router = new DurableTriggerRouter({
      store: new InMemoryTriggerDedupeStore(),
      runner,
      now: makeClock().now,
    })

    const first = await router.signal(event())
    const duplicate = await router.signal(event())
    expect(first).toMatchObject({ kind: 'started', taskId: 'task_1', runId: 'run_1' })
    expect(duplicate).toMatchObject({ kind: 'duplicate', taskId: 'task_1', runId: 'run_1' })
    expect(started).toBe(1)
  })

  test('a rejected delivery stays rejected on retry', async () => {
    const runner = new FakeRunner()
    runner.start = async () => ({ kind: 'rejected', reason: 'no bot is configured for this account' })
    const store = new InMemoryTriggerDedupeStore()
    const router = new DurableTriggerRouter({ store, runner, now: makeClock().now })

    const first = await router.signal(event())
    expect(first).toEqual({
      kind: 'rejected',
      eventKey: 'webhook:evt_1',
      reason: 'no bot is configured for this account',
    })

    const retry = await router.signal(event())
    expect(retry).toMatchObject({ kind: 'rejected', eventKey: 'webhook:evt_1' })
    expect(runner.starts).toHaveLength(1)
    expect(store.get('webhook:evt_1')?.outcome).toBe('rejected')
  })

  test('an event that names no bot, account or workflow is rejected without reaching the runner', async () => {
    const runner = new FakeRunner()
    const router = new DurableTriggerRouter({
      store: new InMemoryTriggerDedupeStore(),
      runner,
      now: makeClock().now,
    })

    const outcome = await router.signal({
      source: 'external',
      eventId: 'evt_untargeted',
      occurredAt: NOW,
    })
    expect(outcome.kind).toBe('rejected')
    expect(runner.starts).toHaveLength(0)
  })

  test('signalling a waiting task returns signaled with its run id', async () => {
    const runner = new FakeRunner()
    const router = new DurableTriggerRouter({
      store: new InMemoryTriggerDedupeStore(),
      runner,
      now: makeClock().now,
    })

    const outcome = await router.signal(event({ taskId: 'task_waiting' }))
    expect(outcome).toEqual({ kind: 'signaled', taskId: 'task_waiting', runId: 'run_waiting' })
    expect(runner.signals).toHaveLength(1)
    expect(runner.signals[0]?.taskId).toBe('task_waiting')
    expect(runner.starts).toHaveLength(0)

    const duplicate = await router.signal(event({ taskId: 'task_waiting' }))
    expect(duplicate).toEqual({
      kind: 'duplicate',
      eventKey: 'webhook:evt_1',
      taskId: 'task_waiting',
      runId: 'run_waiting',
    })
    expect(runner.signals).toHaveLength(1)
  })

  test('signalling a task that is not waiting is rejected and recorded', async () => {
    const runner = new FakeRunner()
    runner.signal = async () => ({ kind: 'rejected', reason: 'task is not waiting for input' })
    const store = new InMemoryTriggerDedupeStore()
    const router = new DurableTriggerRouter({ store, runner, now: makeClock().now })

    const outcome = await router.signal(event({ taskId: 'task_running' }))
    expect(outcome).toEqual({
      kind: 'rejected',
      eventKey: 'webhook:evt_1',
      reason: 'task is not waiting for input',
    })
    expect(store.get('webhook:evt_1')?.outcome).toBe('rejected')

    const retry = await router.signal(event({ taskId: 'task_running' }))
    expect(retry.kind).toBe('rejected')
    expect(runner.signals).toHaveLength(1)
  })

  test('a start failure is rejected and never recorded as started', async () => {
    const runner = new FakeRunner()
    runner.start = async () => {
      throw new Error('runtime is unavailable')
    }
    const store = new InMemoryTriggerDedupeStore()
    const router = new DurableTriggerRouter({ store, runner, now: makeClock().now })

    const outcome = await router.signal(event())
    expect(outcome).toMatchObject({ kind: 'rejected', reason: 'runtime is unavailable' })
    const record = store.get('webhook:evt_1')
    expect(record?.outcome).not.toBe('started')
    expect(record?.taskId).toBeUndefined()
    expect(record?.runId).toBeUndefined()
  })

  test('a dedupe write failure after a start still returns started and reports the failure', async () => {
    const reported: unknown[] = []
    const router = new DurableTriggerRouter({
      store: new FailingRecordStore(),
      runner: new FakeRunner(),
      now: makeClock().now,
      onStoreError: (error) => void reported.push(error),
    })

    const outcome = await router.signal(event())
    expect(outcome).toEqual({ kind: 'started', taskId: 'task_new', runId: 'run_1' })
    expect(reported).toHaveLength(1)
    expect((reported[0] as Error).message).toBe('disk full')
  })

  test('dedupe survives a new router over the same database file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-trigger-'))
    const path = join(dir, 'runtime.db')
    let db: Database | undefined
    let reopenedDb: Database | undefined
    try {
      db = new Database(path, { create: true })
      const firstRunner = new FakeRunner()
      const first = new DurableTriggerRouter({
        store: new SqliteTriggerDedupeStore(db),
        runner: firstRunner,
        now: makeClock().now,
      })
      const started = await first.signal(event({ dedupeKey: 'schedule:morning' }))
      expect(started).toMatchObject({ kind: 'started', taskId: 'task_new', runId: 'run_1' })
      db.close()
      db = undefined

      const secondRunner = new FakeRunner()
      reopenedDb = new Database(path, { create: true })
      const second = new DurableTriggerRouter({
        store: new SqliteTriggerDedupeStore(reopenedDb),
        runner: secondRunner,
        now: makeClock().now,
      })
      const reopened = await second.signal(event({ dedupeKey: 'schedule:morning' }))
      expect(reopened).toEqual({
        kind: 'duplicate',
        eventKey: 'schedule:morning',
        taskId: 'task_new',
        runId: 'run_1',
      })
      expect(secondRunner.starts).toHaveLength(0)
    } finally {
      db?.close()
      reopenedDb?.close()
      cleanup(dir)
    }
  })
})
