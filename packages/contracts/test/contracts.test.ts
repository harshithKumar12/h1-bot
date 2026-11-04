import { describe, expect, test } from 'bun:test'
import {
  assertTransition,
  canCreateBot,
  canStartTask,
  canTransition,
  classify,
  defaultPermissionPolicy,
  FatalError,
  InMemoryEntitlement,
  InMemoryHarness,
  InMemoryPermission,
  InMemoryRuntime,
  InMemorySecrets,
  isEntitlementExpired,
  isRetryable,
  makeEvent,
  NeedsApprovalError,
  RetryableError,
  TASK_STATES,
  TASK_TRANSITIONS,
  type Entitlement,
  type PermissionContext,
} from '../src/index.js'

describe('task state machine', () => {
  test('all states are covered by the transition table', () => {
    for (const state of TASK_STATES) {
      expect(TASK_TRANSITIONS[state]).toBeDefined()
    }
  })

  test('legal and illegal transitions', () => {
    expect(canTransition('queued', 'running')).toBe(true)
    expect(canTransition('running', 'waiting_approval')).toBe(true)
    expect(canTransition('failed', 'running')).toBe(true) // retry
    expect(canTransition('done', 'running')).toBe(false)
    expect(canTransition('cancelled', 'queued')).toBe(false)
    expect(() => assertTransition('done', 'running')).toThrow(FatalError)
    expect(() => assertTransition('queued', 'running')).not.toThrow()
  })
})

describe('event envelope', () => {
  test('builds a well-formed envelope', () => {
    const event = makeEvent(
      { taskId: 't1', botId: 'b1', type: 'agent.message', payload: { text: 'hi' }, ts: 1000 },
      1,
      'evt_1',
    )
    expect(event).toEqual({
      id: 'evt_1',
      taskId: 't1',
      botId: 'b1',
      seq: 1,
      type: 'agent.message',
      ts: 1000,
      payload: { text: 'hi' },
    })
  })

  test('rejects invalid seq', () => {
    expect(() => makeEvent({ taskId: 't', botId: 'b', type: 'error', payload: {} }, 0)).toThrow(RangeError)
  })
})

describe('error classes', () => {
  test('classifies our errors and treats strangers as fatal', () => {
    expect(classify(new RetryableError('busy'))).toBe('retryable')
    expect(classify(new NeedsApprovalError('approve'))).toBe('needs_approval')
    expect(classify(new FatalError('bad key'))).toBe('fatal')
    expect(classify(new Error('boom'))).toBe('fatal')
    expect(isRetryable(new RetryableError('busy'))).toBe(true)
    expect(isRetryable(new Error('boom'))).toBe(false)
  })

  test('carries a machine code', () => {
    const error = new RetryableError('rate limited', { code: 'provider_busy' })
    expect(error.kind).toBe('retryable')
    expect(error.code).toBe('provider_busy')
  })
})

const baseEntitlement: Entitlement = {
  accountId: 'acct_1',
  plan: 'trial',
  status: 'trial',
  botLimit: 2,
  botsUsed: 0,
  deviceLimit: 2,
  trialEndsAt: 2_000,
  periodEndsAt: null,
  features: { automation: false, integrations: false },
  updatedAt: 1_000,
}

describe('entitlement', () => {
  test('trial expiry blocks new bots and tasks', () => {
    expect(isEntitlementExpired(baseEntitlement, 1_500)).toBe(false)
    expect(isEntitlementExpired(baseEntitlement, 2_500)).toBe(true)
    expect(canStartTask(baseEntitlement, 1_500)).toBe(true)
    expect(canStartTask(baseEntitlement, 2_500)).toBe(false)
  })

  test('bot limit blocks new bots but not tasks', () => {
    const atLimit: Entitlement = { ...baseEntitlement, botsUsed: 2 }
    expect(canCreateBot(atLimit, 1_500)).toBe(false)
    expect(canStartTask(atLimit, 1_500)).toBe(true)
  })
})

describe('InMemoryRuntime', () => {
  test('creates, transitions, logs events and is idempotent', async () => {
    const runtime = new InMemoryRuntime()
    const input = {
      botId: 'bot_1',
      goal: 'do the thing',
      workspaceDir: '/ws',
      permissionLevel: 'workspace_write' as const,
      model: { provider: 'deepseek', model: 'v4.1-flash' },
      idempotencyKey: 'dup-key',
    }
    const task = await runtime.createTask(input)
    const again = await runtime.createTask(input)
    expect(again.id).toBe(task.id)

    const running = await runtime.transition(task.id, 'running')
    expect(running.state).toBe('running')
    expect(running.attempts).toBe(1)

    const history = await runtime.history(task.id)
    expect(history.map((event) => event.type)).toEqual(['task.created', 'task.state'])
    expect(history.map((event) => event.seq)).toEqual([1, 2])
  })

  test('illegal transition throws', async () => {
    const runtime = new InMemoryRuntime()
    const task = await runtime.createTask({
      botId: 'b',
      goal: 'g',
      workspaceDir: '/ws',
      permissionLevel: 'read_only',
      model: { provider: 'p', model: 'm' },
    })
    let threw = false
    try {
      await runtime.transition(task.id, 'done')
    } catch (error) {
      threw = error instanceof FatalError
    }
    expect(threw).toBe(true)
  })

  test('subscribers receive live events', async () => {
    const runtime = new InMemoryRuntime()
    const task = await runtime.createTask({
      botId: 'b',
      goal: 'g',
      workspaceDir: '/ws',
      permissionLevel: 'read_only',
      model: { provider: 'p', model: 'm' },
    })
    const seen: string[] = []
    const unsubscribe = runtime.subscribe(task.id, (event) => seen.push(event.type))
    await runtime.transition(task.id, 'running')
    unsubscribe()
    await runtime.transition(task.id, 'done')
    expect(seen).toEqual(['task.state'])
  })

  test('checkpoint records an id', async () => {
    const runtime = new InMemoryRuntime()
    const task = await runtime.createTask({
      botId: 'b',
      goal: 'g',
      workspaceDir: '/ws',
      permissionLevel: 'read_only',
      model: { provider: 'p', model: 'm' },
    })
    const { checkpointId } = await runtime.checkpoint(task.id, { state: { step: 1 } })
    expect(checkpointId).toContain(task.id)
  })
})

describe('InMemorySecrets', () => {
  test('round-trips values but lists only names', async () => {
    const secrets = new InMemorySecrets()
    await secrets.set('model.deepseek.apiKey', 'sk-secret')
    expect(await secrets.get('model.deepseek.apiKey')).toBe('sk-secret')
    expect(await secrets.has('model.deepseek.apiKey')).toBe(true)
    const names = await secrets.list()
    expect(names).toEqual(['model.deepseek.apiKey'])
    expect(JSON.stringify(names)).not.toContain('sk-secret')
    await secrets.delete('model.deepseek.apiKey')
    expect(await secrets.get('model.deepseek.apiKey')).toBeNull()
  })
})

describe('InMemoryPermission', () => {
  const context: PermissionContext = {
    botId: 'b',
    taskId: 't',
    workspaceDir: '/ws',
    level: 'restricted_shell',
  }

  test('asks for shell, allows reads', async () => {
    const permission = new InMemoryPermission()
    expect(await permission.check(context, { name: 'shell', input: { cmd: 'ls' } })).toBe('ask')
    expect(await permission.check(context, { name: 'read_file', input: {} })).toBe('allow')
    expect(defaultPermissionPolicy(context, { name: 'browser', input: {} })).toBe('ask')
  })

  test('requestApproval returns a decision', async () => {
    const permission = new InMemoryPermission({ autoDecide: () => 'rejected' })
    const result = await permission.requestApproval(context, { name: 'shell', input: {} }, 'risky')
    expect(result.outcome).toBe('rejected')
    expect(result.requestId).toStartWith('approval_')
  })
})

describe('InMemoryHarness', () => {
  test('starts, streams queued events, runs tools and stops', async () => {
    const harness = new InMemoryHarness()
    const { runId } = await harness.start({
      taskId: 't',
      botId: 'b',
      goal: 'g',
      workspaceDir: '/ws',
      model: { provider: 'p', model: 'm' },
      permissionLevel: 'read_only',
    })
    expect(harness.isRunning(runId)).toBe(true)
    harness.queue(runId, { type: 'agent.message', payload: { text: 'working' } })

    const seen: string[] = []
    await harness.stream(runId, (event) => seen.push(event.type))
    expect(seen).toEqual(['agent.message'])
    expect(harness.isRunning(runId)).toBe(false)

    const result = await harness.callTool({ runId, call: { name: 'read_file', input: { path: 'a' } } })
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ tool: 'read_file', input: { path: 'a' } })
  })
})

describe('InMemoryEntitlement', () => {
  test('enforces bot limit and expiry via the port', async () => {
    const port = new InMemoryEntitlement({ now: () => 1_500 })
    port.seed({ ...baseEntitlement, accountId: 'acct_2' })
    expect(await port.canCreateBot('acct_2')).toBe(true)
    expect(await port.canStartTask('acct_2')).toBe(true)

    const expired = new InMemoryEntitlement({ now: () => 3_000 })
    expired.seed({ ...baseEntitlement, accountId: 'acct_3' })
    expect(await expired.canStartTask('acct_3')).toBe(false)
  })
})
