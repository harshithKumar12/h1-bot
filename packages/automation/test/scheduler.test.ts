import { describe, expect, test } from 'bun:test'
import { resolveFlags } from '../src/flags.js'
import { AlwaysOnScheduler, dueScheduleSlot } from '../src/scheduler.js'
import { InMemoryTriggerLedger } from '../src/registry.js'
import type { ProactivePolicyInput, ScheduleTrigger, TriggerLedger } from '../src/types.js'
import { ACCOUNT, NOW, fixedLedger } from './helpers.js'

const NINE_AM = Date.UTC(2026, 0, 5, 9, 0, 0)

function schedule(overrides: Partial<ScheduleTrigger> = {}): ScheduleTrigger {
  return {
    id: 'trg_cron',
    kind: 'schedule',
    name: 'Nine',
    accountId: ACCOUNT,
    workflowId: 'wf_1',
    enabled: true,
    cron: '0 9 * * *',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function scheduler(options: { flags?: ReturnType<typeof resolveFlags>; ledger?: TriggerLedger } = {}) {
  return new AlwaysOnScheduler({
    ledger: options.ledger ?? new InMemoryTriggerLedger(),
    flags: options.flags ?? resolveFlags({ alwaysOn: true }),
    now: () => NOW,
  })
}

function policy(overrides: Partial<ProactivePolicyInput> = {}): ProactivePolicyInput {
  return {
    accountId: ACCOUNT,
    workflowId: 'wf_1',
    everyMs: 60_000,
    maxRunsPerDay: 10,
    ...overrides,
  }
}

describe('dueScheduleSlot', () => {
  test('fires inside the current minute', () => {
    expect(dueScheduleSlot(schedule(), NINE_AM)).toBe(NINE_AM)
    expect(dueScheduleSlot(schedule(), NINE_AM + 30_000)).toBe(NINE_AM)
  })

  test('does not fire for a stale slot without catch-up', () => {
    expect(dueScheduleSlot(schedule(), NINE_AM + 2 * 60_000)).toBeNull()
  })

  test('catches up the latest missed slot when asked', () => {
    expect(dueScheduleSlot(schedule({ catchUp: true }), NINE_AM + 3 * 60 * 60_000)).toBe(NINE_AM)
  })

  test('does not fire a slot that was already claimed', () => {
    expect(dueScheduleSlot(schedule({ lastSlot: NINE_AM }), NINE_AM)).toBeNull()
    expect(dueScheduleSlot(schedule({ lastSlot: NINE_AM - 24 * 60 * 60_000 }), NINE_AM)).toBe(NINE_AM)
  })
})

describe('AlwaysOnScheduler (M2)', () => {
  test('is disabled unless the feature flag is on', async () => {
    await expect(scheduler({ flags: resolveFlags() }).tick(NOW)).rejects.toMatchObject({
      code: 'feature_disabled',
    })
  })

  test('registers, lists and removes policies', () => {
    const alwaysOn = scheduler()
    const registered = alwaysOn.register(policy({ id: 'policy_1' }))
    expect(registered).toMatchObject({ id: 'policy_1', enabled: true, lastSlot: NOW })
    expect(alwaysOn.list(ACCOUNT)).toHaveLength(1)
    expect(alwaysOn.list('other')).toEqual([])
    expect(() => alwaysOn.register(policy({ id: 'policy_1' }))).toThrow(/already exists/)
    expect(alwaysOn.remove('policy_1')).toBe(true)
    expect(alwaysOn.remove('policy_1')).toBe(false)
  })

  test.each([
    ['bad cadence', { everyMs: 30_000 }, /everyMs/],
    ['bad cap', { maxRunsPerDay: 0 }, /maxRunsPerDay/],
    ['bad quiet start', { quietHours: { startHour: 24, endHour: 6 } }, /startHour/],
    ['bad quiet end', { quietHours: { startHour: 1, endHour: -1 } }, /endHour/],
    ['missing account', { accountId: '' }, /accountId/],
    ['missing workflow', { workflowId: '' }, /workflowId/],
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => scheduler().register(policy(overrides as Partial<ProactivePolicyInput>))).toThrow(
      message as RegExp,
    )
  })

  test('fires once per cadence slot', async () => {
    const alwaysOn = scheduler()
    alwaysOn.register(policy({ id: 'policy_1' }))
    const first = await alwaysOn.tick(NOW + 60_000)
    expect(first).toHaveLength(1)
    expect(first[0]?.slot).toBe(NOW + 60_000)
    const second = await alwaysOn.tick(NOW + 60_000)
    expect(second).toEqual([])
    const third = await alwaysOn.tick(NOW + 120_000)
    expect(third).toHaveLength(1)
  })

  test('honours quiet hours by skipping the slot', async () => {
    const alwaysOn = scheduler()
    alwaysOn.register(
      policy({ id: 'policy_1', startAt: NINE_AM, quietHours: { startHour: 9, endHour: 10 } }),
    )
    await expect(alwaysOn.tick(NINE_AM + 30 * 60_000)).resolves.toEqual([])
    // The next slot outside the quiet window fires.
    await expect(alwaysOn.tick(NINE_AM + 61 * 60_000)).resolves.toHaveLength(1)
  })

  test('honours the daily run cap', async () => {
    const alwaysOn = scheduler()
    alwaysOn.register(policy({ id: 'policy_1', maxRunsPerDay: 1 }))
    expect(await alwaysOn.tick(NOW + 60_000)).toHaveLength(1)
    expect(await alwaysOn.tick(NOW + 120_000)).toEqual([])
    expect(await alwaysOn.tick(NOW + 180_000)).toEqual([])
  })

  test('does not fire a slot the ledger already claimed', async () => {
    const alwaysOn = scheduler({ ledger: new InMemoryTriggerLedger() })
    alwaysOn.register(policy({ id: 'policy_1' }))
    // Claim the slot up front through the same ledger the scheduler uses.
    const ledger = new InMemoryTriggerLedger()
    const other = new AlwaysOnScheduler({
      ledger,
      flags: resolveFlags({ alwaysOn: true }),
      now: () => NOW,
    })
    other.register(policy({ id: 'policy_1' }))
    await ledger.claim(`proactive:policy_1:${NOW + 60_000}`)
    expect(await other.tick(NOW + 60_000)).toEqual([])
    expect(await alwaysOn.tick(NOW + 60_000)).toHaveLength(1)
  })

  test('stops spinning after the ledger always refuses', async () => {
    const alwaysOn = scheduler({ ledger: fixedLedger(false) })
    alwaysOn.register(policy({ id: 'policy_1' }))
    expect(await alwaysOn.tick(NOW + 60_000)).toEqual([])
    expect(await alwaysOn.tick(NOW + 60_000)).toEqual([])
  })

  test('starts and stops the background loop', () => {
    const alwaysOn = scheduler()
    alwaysOn.start({ onFire: async () => undefined, intervalMs: 60_000 })
    expect(alwaysOn.isRunning()).toBe(true)
    expect(() => alwaysOn.start({ onFire: async () => undefined })).toThrow(/already running/)
    alwaysOn.stop()
    expect(alwaysOn.isRunning()).toBe(false)
    expect(() => alwaysOn.start({ onFire: async () => undefined, intervalMs: 10 })).toThrow(/at least 1000/)
  })
})
