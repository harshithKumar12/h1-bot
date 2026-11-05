import { describe, expect, test } from 'bun:test'
import { resolveFlags } from '../src/flags.js'
import { InMemoryMemoryStore, LearnedWorkflowStore, MemoryService } from '../src/memory.js'
import { normalizeWorkflow } from '../src/registry.js'
import type { LearnedObservation } from '../src/types.js'
import { ACCOUNT, NOW, RUNNER } from './helpers.js'

function memoryService(flags = resolveFlags({ memory: true })) {
  let now = NOW
  const store = new InMemoryMemoryStore({ now: () => now })
  const service = new MemoryService({ store, flags, now: () => now })
  return {
    service,
    store,
    advance(ms: number) {
      now += ms
    },
  }
}

describe('MemoryService (M1)', () => {
  test('is disabled unless the feature flag is on', async () => {
    const { service } = memoryService(resolveFlags())
    await expect(
      service.remember({ accountId: ACCOUNT, scope: 'account', key: 'k', value: 1 }),
    ).rejects.toMatchObject({ code: 'feature_disabled' })
    await expect(service.recall({ accountId: ACCOUNT })).rejects.toMatchObject({ code: 'feature_disabled' })
    await expect(service.list(ACCOUNT)).rejects.toMatchObject({ code: 'feature_disabled' })
  })

  test('remembers, reads and overwrites a record', async () => {
    const { service } = memoryService()
    const first = await service.remember({
      accountId: ACCOUNT,
      scope: 'workflow',
      scopeId: 'wf_1',
      key: 'summary',
      value: { text: 'hello' },
      tags: ['daily'],
      source: 'test',
    })
    expect(first.id.startsWith('mem_')).toBe(true)
    expect(first.createdAt).toBe(NOW)
    expect(first.updatedAt).toBe(NOW)
    expect(first.tags).toEqual(['daily'])
    expect(Object.isFrozen(first.tags)).toBe(true)

    await expect(service.get(ACCOUNT, 'workflow', 'summary', 'wf_1')).resolves.toEqual(first)
    await expect(service.get(ACCOUNT, 'workflow', 'summary', 'other')).resolves.toBeNull()

    const second = await service.remember({
      accountId: ACCOUNT,
      scope: 'workflow',
      scopeId: 'wf_1',
      key: 'summary',
      value: { text: 'updated' },
    })
    expect(second.id).toBe(first.id)
    expect(second.createdAt).toBe(NOW)
    expect(second.value).toEqual({ text: 'updated' })
    expect(second.tags).toEqual([])
  })

  test('expires records by TTL', async () => {
    const { service, advance } = memoryService()
    await service.remember({
      accountId: ACCOUNT,
      scope: 'account',
      key: 'temporary',
      value: 'x',
      ttlMs: 1000,
    })
    expect(await service.get(ACCOUNT, 'account', 'temporary')).not.toBeNull()
    advance(1000)
    expect(await service.get(ACCOUNT, 'account', 'temporary')).toBeNull()
    expect(await service.recall({ accountId: ACCOUNT })).toEqual([])
    expect(await service.recall({ accountId: ACCOUNT, includeExpired: true })).toHaveLength(1)
  })

  test('queries by scope, key, tags, text and limit', async () => {
    const { service } = memoryService()
    await service.remember({
      accountId: ACCOUNT,
      scope: 'bot',
      scopeId: 'bot_1',
      key: 'profile',
      value: { role: 'analyst' },
      tags: ['vip', 'beta'],
    })
    await service.remember({
      accountId: ACCOUNT,
      scope: 'account',
      key: 'note',
      value: 'hello world',
      tags: ['beta'],
    })
    await service.remember({ accountId: 'other', scope: 'account', key: 'outside', value: 1 })

    expect(await service.recall({ accountId: ACCOUNT })).toHaveLength(2)
    expect(await service.recall({ accountId: ACCOUNT, scope: 'bot' })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, scopeId: 'bot_1' })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, key: 'note' })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, tags: ['beta'] })).toHaveLength(2)
    expect(await service.recall({ accountId: ACCOUNT, tags: ['vip'] })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, text: 'HELLO' })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, text: 'analyst' })).toHaveLength(1)
    expect(await service.recall({ accountId: ACCOUNT, limit: 1 })).toHaveLength(1)
    expect(await service.list(ACCOUNT)).toHaveLength(2)
  })

  test('forgets one record and clears an account', async () => {
    const { service, store } = memoryService()
    await service.remember({ accountId: ACCOUNT, scope: 'account', key: 'a', value: 1 })
    await service.remember({ accountId: ACCOUNT, scope: 'account', key: 'b', value: 2 })
    await service.remember({ accountId: 'other', scope: 'account', key: 'c', value: 3 })

    expect(await service.forget(ACCOUNT, 'account', 'a')).toBe(true)
    expect(await service.forget(ACCOUNT, 'account', 'a')).toBe(false)
    expect(await service.list(ACCOUNT)).toHaveLength(1)
    expect(await store.clear(ACCOUNT)).toBe(1)
    expect(await service.list(ACCOUNT)).toEqual([])
    expect(await service.list('other')).toHaveLength(1)
  })

  test('validates its input', async () => {
    const { service } = memoryService()
    const base = { accountId: ACCOUNT, scope: 'account' as const, key: 'k', value: 1 }
    await expect(service.remember({ ...base, scope: 'galaxy' as never })).rejects.toThrow(/scope/)
    await expect(service.remember({ ...base, key: 'bad key!' })).rejects.toThrow(/key is invalid/)
    await expect(service.remember({ ...base, scopeId: '' })).rejects.toThrow(/scopeId/)
    await expect(service.remember({ ...base, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })).rejects.toThrow(
      /more than 20 tags/,
    )
    await expect(service.remember({ ...base, tags: [' '] })).rejects.toThrow(/tag is invalid/)
    await expect(service.remember({ ...base, tags: ['x'.repeat(101)] })).rejects.toThrow(/tag is invalid/)
    await expect(service.remember({ ...base, ttlMs: 10 })).rejects.toThrow(/ttlMs/)
    const circular: Record<string, unknown> = {}
    circular.self = circular
    await expect(service.remember({ ...base, value: circular })).rejects.toThrow(/JSON-serialisable/)
  })
})

describe('LearnedWorkflowStore (M1)', () => {
  const workflow = normalizeWorkflow(
    {
      id: 'wf_learn',
      name: 'Research run',
      accountId: ACCOUNT,
      runner: RUNNER,
      steps: [{ kind: 'action', action: { type: 'call_tool', tool: 'search' } }],
    },
    NOW,
  )

  function observation(outcomes: LearnedObservation['outcomes']): LearnedObservation {
    return { accountId: ACCOUNT, workflow, outcomes }
  }

  const successful = observation([
    { actionType: 'call_tool', tool: 'search', input: { query: 'x' }, ok: true },
    { actionType: 'call_tool', tool: 'fetch', input: { url: 'https://example.com', apiKey: 'secret' }, ok: true },
  ])

  test('is disabled unless the feature flag is on', async () => {
    const store = new LearnedWorkflowStore({ flags: resolveFlags(), now: () => NOW })
    await expect(store.observe(successful)).rejects.toMatchObject({ code: 'feature_disabled' })
    expect(() => store.list(ACCOUNT)).toThrow(/feature flag/)
  })

  test('skips runs that failed or used fewer than two tools', async () => {
    const store = new LearnedWorkflowStore({
      flags: resolveFlags({ learnedWorkflows: true }),
      now: () => NOW,
    })
    expect(await store.observe(observation([]))).toBeNull()
    expect(await store.observe(observation([{ actionType: 'call_tool', tool: 'a', ok: false }]))).toBeNull()
    expect(await store.observe(observation([{ actionType: 'call_tool', tool: 'a', ok: true }]))).toBeNull()
    expect(
      await store.observe(observation([
        { actionType: 'run_task', ok: true },
        { actionType: 'run_task', ok: true },
      ])),
    ).toBeNull()
  })

  test('proposes a disabled workflow with redacted tool input', async () => {
    const store = new LearnedWorkflowStore({
      flags: resolveFlags({ learnedWorkflows: true }),
      now: () => NOW,
    })
    const learned = await store.observe(successful)
    expect(learned).not.toBeNull()
    expect(learned?.id.startsWith('lw_')).toBe(true)
    expect(learned?.successCount).toBe(1)
    expect(learned?.lastRunAt).toBe(NOW)
    expect(learned?.proposal.enabled).toBe(false)
    expect(learned?.proposal.name).toBe('Learned: Research run')
    expect(learned?.proposal.steps).toHaveLength(2)
    expect(learned?.proposal.steps[1]).toMatchObject({
      kind: 'action',
      action: { type: 'call_tool', tool: 'fetch' },
    })
    expect(JSON.stringify(learned?.proposal)).not.toContain('secret')
    expect(JSON.stringify(learned?.proposal)).toContain('[redacted]')
  })

  test('counts repeated signatures and lists per account', async () => {
    const store = new LearnedWorkflowStore({
      flags: resolveFlags({ learnedWorkflows: true }),
      now: () => NOW,
    })
    const first = await store.observe(successful)
    const second = await store.observe(successful)
    expect(second?.id).toBe(first?.id)
    expect(second?.successCount).toBe(2)
    expect(store.list(ACCOUNT)).toHaveLength(1)
    expect(store.list('other')).toEqual([])
    expect(store.get(ACCOUNT, second?.id ?? '')).toEqual(second)
    expect(store.get(ACCOUNT, 'nope')).toBeNull()
  })
})
