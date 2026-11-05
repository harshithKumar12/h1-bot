import { describe, expect, test } from 'bun:test'
import {
  AgentRegistry,
  InMemoryEventBus,
  InMemoryTriggerLedger,
  NOOP_NOTIFIER,
  RecordingNotifier,
  TriggerRegistry,
  WorkflowRegistry,
  normalizeAgent,
  normalizeTrigger,
  normalizeWorkflow,
  requireId,
  resolveDelegationPolicy,
  validateRunner,
} from '../src/registry.js'
import type { AgentInput, TriggerInput, WorkflowInput } from '../src/types.js'
import { ACCOUNT, BOT, NOW, RUNNER } from './helpers.js'

function workflowInput(overrides: Partial<WorkflowInput> = {}): WorkflowInput {
  return {
    name: 'Daily digest',
    accountId: ACCOUNT,
    runner: RUNNER,
    steps: [{ kind: 'action', action: { type: 'set_variable', name: 'x', value: 1 } }],
    ...overrides,
  }
}

function triggerInput(overrides: Partial<TriggerInput> = {}): TriggerInput {
  return {
    kind: 'manual',
    name: 'Run now',
    accountId: ACCOUNT,
    workflowId: 'wf_1',
    ...overrides,
  } as TriggerInput
}

function agentInput(overrides: Partial<AgentInput> = {}): AgentInput {
  return {
    name: 'Researcher',
    accountId: ACCOUNT,
    goalTemplate: 'Research {{topic}}',
    runner: RUNNER,
    plan: [{ title: 'Search' }],
    ...overrides,
  }
}

describe('workflow normalisation', () => {
  test('applies defaults and freezes the definition', () => {
    const definition = normalizeWorkflow(workflowInput(), NOW)
    expect(definition.id.startsWith('wf_')).toBe(true)
    expect(definition.enabled).toBe(true)
    expect(definition.maxSteps).toBe(200)
    expect(definition.createdAt).toBe(NOW)
    expect(Object.isFrozen(definition)).toBe(true)
  })

  test('keeps explicit ids and agent ownership', () => {
    const definition = normalizeWorkflow(
      workflowInput({
        id: 'wf_digest',
        agentId: 'agent_1',
        description: 'A digest',
        variables: { threshold: 3 },
        enabled: false,
        steps: [
          {
            kind: 'action',
            action: {
              type: 'delegate',
              agentId: 'agent_2',
              goal: 'Summarise {{variables.threshold}}',
            },
          },
        ],
      }),
      NOW,
    )
    expect(definition.id).toBe('wf_digest')
    expect(definition.agentId).toBe('agent_1')
    expect(definition.enabled).toBe(false)
    expect(definition.variables).toEqual({ threshold: 3 })
  })

  test.each([
    ['empty steps', { steps: [] }, /non-empty/],
    ['bad id', { id: 'bad id!' }, /must match/],
    ['empty name', { name: ' ' }, /non-empty/],
    ['bad runner', { runner: { botId: BOT } }, /runner.workspaceDir/],
    ['bad permission', { runner: { ...RUNNER, permissionLevel: 'root' } }, /permissionLevel/],
    ['delegate without agent', {
      steps: [{ kind: 'action', action: { type: 'delegate', agentId: 'agent_2', goal: 'x' } }],
    }, /agentId/],
    ['bad condition', {
      // eslint-disable-next-line unicorn/no-thenable -- `then` is the workflow DSL field name.
      steps: [{ kind: 'branch', condition: { op: 'nope', left: 1 }, then: [] }],
    }, /not a supported|non-empty/],
    ['bad loop limit', {
      steps: [{ kind: 'loop', over: { $ref: 'x' }, maxIterations: 5000, body: [] }],
    }, /maxIterations|non-empty/],
    ['maxSteps below count', {
      maxSteps: 1,
      steps: [
        { kind: 'action', action: { type: 'emit', eventType: 'a' } },
        { kind: 'action', action: { type: 'emit', eventType: 'b' } },
      ],
    }, /maxSteps/],
    ['unknown action', {
      steps: [{ kind: 'action', action: { type: 'explode' } }],
    }, /not a supported action/],
    ['bad variable name', {
      steps: [{ kind: 'action', action: { type: 'set_variable', name: '1x', value: 1 } }],
    }, /valid variable name/],
    ['non-json variables', {}, /JSON-serialisable/],
  ])('rejects %s', (_label, overrides, message) => {
    const input = workflowInput(overrides as Partial<WorkflowInput>)
    if (_label === 'non-json variables') {
      const circular: Record<string, unknown> = {}
      circular.self = circular
      input.variables = circular
    }
    expect(() => normalizeWorkflow(input, NOW)).toThrow(message as RegExp)
  })

  test('rejects an unsupported step kind', () => {
    expect(() =>
      normalizeWorkflow(workflowInput({ steps: [{ kind: 'jump' } as never] }), NOW),
    ).toThrow(/not a supported step/)
  })
})

describe('WorkflowRegistry', () => {
  test('registers, reads, filters and removes', () => {
    const registry = new WorkflowRegistry({ now: () => NOW })
    const definition = registry.register(workflowInput({ id: 'wf_digest' }))
    expect(registry.get('wf_digest')).toBe(definition)
    expect(registry.find('wf_digest')).toBe(definition)
    expect(registry.find('nope')).toBeUndefined()
    expect(registry.list(ACCOUNT)).toHaveLength(1)
    expect(registry.list('other')).toHaveLength(0)
    expect(() => registry.register(workflowInput({ id: 'wf_digest' }))).toThrow(/already exists/)
    expect(() => registry.get('nope')).toThrow(/Unknown workflow/)
    expect(registry.remove('wf_digest')).toBe(true)
    expect(registry.remove('wf_digest')).toBe(false)
  })
})

describe('trigger normalisation', () => {
  test('normalises a schedule and keeps catch-up', () => {
    const trigger = normalizeTrigger(triggerInput({ kind: 'schedule', cron: '0   9 * * MON', catchUp: true }), NOW)
    expect(trigger).toMatchObject({ kind: 'schedule', cron: '0 9 * * MON', catchUp: true, enabled: true })
  })

  test('normalises webhook, event and external triggers', () => {
    const webhook = normalizeTrigger(
      triggerInput({ kind: 'webhook', path: '/hooks/github', secretKey: 'webhook.github' }),
      NOW,
    )
    expect(webhook).toMatchObject({ kind: 'webhook', toleranceMs: 300_000 })

    const event = normalizeTrigger(triggerInput({ kind: 'event', eventTypes: ['task.done'], botId: BOT }), NOW)
    expect(event).toMatchObject({ kind: 'event', eventTypes: ['task.done'], botId: BOT })

    const external = normalizeTrigger(triggerInput({ kind: 'external', sourceId: 'inbox' }), NOW)
    expect(external).toMatchObject({ kind: 'external', pollIntervalMs: 60_000 })
  })

  test.each([
    ['bad path', { kind: 'webhook', path: 'hooks/github', secretKey: 's' }, /Invalid webhook path/],
    ['traversal', { kind: 'webhook', path: '/hooks/../x', secretKey: 's' }, /Invalid webhook path/],
    ['short tolerance', { kind: 'webhook', path: '/h', secretKey: 's', toleranceMs: 1000 }, /toleranceMs/],
    ['no event types', { kind: 'event', eventTypes: [] }, /eventTypes/],
    ['slow poll', { kind: 'external', sourceId: 'x', pollIntervalMs: 500 }, /pollIntervalMs/],
    ['bad cron', { kind: 'schedule', cron: 'nope' }, /cron/],
    ['unknown kind', { kind: 'smoke-signal' }, /not supported/],
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => normalizeTrigger(triggerInput(overrides as Partial<TriggerInput>), NOW)).toThrow(message as RegExp)
  })
})

describe('TriggerRegistry', () => {
  test('registers, finds webhooks, tracks schedule slots and external polls', () => {
    const registry = new TriggerRegistry({ now: () => NOW })
    registry.register(triggerInput({ id: 'trg_manual' }))
    registry.register(
      triggerInput({ id: 'trg_hook', kind: 'webhook', path: '/hooks/x', secretKey: 'secret' }),
    )
    registry.register(triggerInput({ id: 'trg_cron', kind: 'schedule', cron: '0 9 * * *' }))
    registry.register(triggerInput({ id: 'trg_ext', kind: 'external', sourceId: 'inbox' }))

    expect(registry.findWebhook('/hooks/x')?.id).toBe('trg_hook')
    expect(registry.findWebhook('/hooks/y')).toBeUndefined()

    registry.markScheduleFired('trg_cron', NOW)
    expect(registry.get('trg_cron')).toMatchObject({ lastSlot: NOW })
    registry.markScheduleFired('trg_manual', NOW) // ignored for non-schedule triggers

    expect(registry.externalSince('trg_ext')).toBe(0)
    registry.markExternalPolled('trg_ext', NOW)
    expect(registry.externalSince('trg_ext')).toBe(NOW)

    expect(registry.list(ACCOUNT)).toHaveLength(4)
    expect(() => registry.register(triggerInput({ id: 'trg_manual' }))).toThrow(/already exists/)
    expect(() => registry.get('nope')).toThrow(/Unknown trigger/)
    expect(registry.remove('trg_manual')).toBe(true)
  })

  test('ledger claims are idempotent', async () => {
    const ledger = new InMemoryTriggerLedger()
    expect(await ledger.claim('k')).toBe(true)
    expect(await ledger.claim('k')).toBe(false)
    expect(await ledger.has('k')).toBe(true)
    expect(ledger.size()).toBe(1)
  })
})

describe('event bus and notifier', () => {
  test('delivers events to subscribers until unsubscribed', () => {
    const bus = new InMemoryEventBus()
    const seen: string[] = []
    const unsubscribe = bus.subscribe((event) => seen.push(event.type))
    bus.emit({ id: 'e1', type: 'one', at: NOW })
    unsubscribe()
    bus.emit({ id: 'e2', type: 'two', at: NOW })
    expect(seen).toEqual(['one'])
    expect(bus.list().map((event) => event.type)).toEqual(['one', 'two'])
  })

  test('recording and noop notifiers', async () => {
    const notifier = new RecordingNotifier()
    await notifier.notify('slack', 'hello')
    expect(notifier.messages).toEqual([{ channel: 'slack', message: 'hello' }])
    await expect(NOOP_NOTIFIER.notify('x', 'y')).resolves.toBeUndefined()
  })
})

describe('agent normalisation', () => {
  test('applies defaults', () => {
    const agent = normalizeAgent(agentInput(), NOW)
    expect(agent.id.startsWith('agent_')).toBe(true)
    expect(agent.maxDelegations).toBe(5)
    expect(agent.plan).toEqual([{ title: 'Search' }])
    expect(Object.isFrozen(agent)).toBe(true)
  })

  test('keeps tools and allow-lists', () => {
    const agent = normalizeAgent(
      agentInput({ id: 'agent_1', tools: ['browser'], allowedDelegateAgentIds: ['agent_2'], maxDelegations: 2 }),
      NOW,
    )
    expect(agent.tools).toEqual(['browser'])
    expect(agent.allowedDelegateAgentIds).toEqual(['agent_2'])
    expect(agent.maxDelegations).toBe(2)
  })

  test('rejects bad plans and delegation limits', () => {
    expect(() => normalizeAgent(agentInput({ plan: [] }), NOW)).toThrow(/at least one/)
    expect(() => normalizeAgent(agentInput({ maxDelegations: 99 }), NOW)).toThrow(/maxDelegations/)
    expect(() => normalizeAgent(agentInput({ plan: [{} as never] }), NOW)).toThrow(/title/)
  })

  test('AgentRegistry duplicates and listing', () => {
    const registry = new AgentRegistry({ now: () => NOW })
    registry.register(agentInput({ id: 'agent_1' }))
    expect(registry.get('agent_1').id).toBe('agent_1')
    expect(registry.list(ACCOUNT)).toHaveLength(1)
    expect(() => registry.register(agentInput({ id: 'agent_1' }))).toThrow(/already exists/)
    expect(() => registry.get('nope')).toThrow(/Unknown agent/)
    expect(registry.remove('agent_1')).toBe(true)
  })
})

describe('validation helpers and policy', () => {
  test('requireId and validateRunner', () => {
    expect(requireId('bot_1', 'botId')).toBe('bot_1')
    expect(() => requireId('bad id', 'botId')).toThrow(/must match/)
    expect(validateRunner(RUNNER).botId).toBe(BOT)
    expect(() => validateRunner(null)).toThrow(/required/)
    expect(() => validateRunner({ ...RUNNER, model: { provider: 'p' } })).toThrow(/model/)
  })

  test('resolveDelegationPolicy merges overrides', () => {
    expect(resolveDelegationPolicy()).toEqual({
      maxDepth: 2,
      maxDelegationsPerAgent: 5,
      denyPermissionEscalation: true,
      requireApprovalForCrossBot: true,
    })
    expect(resolveDelegationPolicy({ maxDepth: 1 }).maxDepth).toBe(1)
  })
})
