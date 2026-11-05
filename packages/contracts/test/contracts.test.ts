import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { YAML } from 'bun'
import { describe, expect, test } from 'bun:test'
import {
  assertTransition,
  canCreateBot,
  canStartTask,
  canTransition,
  classify,
  defaultPermissionPolicy,
  FatalError,
  InMemoryAccountProfile,
  InMemoryCheckout,
  InMemoryEntitlement,
  InMemoryHarness,
  InMemoryPairing,
  InMemoryPermission,
  InMemoryRuntime,
  InMemorySecrets,
  isEntitlementExpired,
  isRetryable,
  makeEvent,
  NeedsApprovalError,
  POSTGRES_TABLES,
  RetryableError,
  SQLITE_TABLES,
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

  test('appendEvent writes a durable domain event', async () => {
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
    await runtime.appendEvent(task.id, 'workflow.started', { workflowId: 'wf_1' })
    unsubscribe()

    const history = await runtime.history(task.id)
    const appended = history.at(-1)
    expect(appended?.type).toBe('workflow.started')
    expect(appended?.payload).toEqual({ workflowId: 'wf_1' })
    expect(history.map((event) => event.seq)).toEqual([1, 2])
    expect(seen).toEqual(['workflow.started'])
  })

  test('appendEvent rejects an unknown task', async () => {
    const runtime = new InMemoryRuntime()
    await expect(runtime.appendEvent('task_missing', 'workflow.started', {})).rejects.toBeInstanceOf(FatalError)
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

describe('table names', () => {
  test('the control plane has session and pairing-code tables', () => {
    expect(POSTGRES_TABLES).toContain('sessions')
    expect(POSTGRES_TABLES).toContain('pairing_codes')
  })

  test('the desktop database has automation tables', () => {
    for (const table of [
      'automation_workflows',
      'automation_triggers',
      'automation_agents',
      'automation_memory',
      'automation_trigger_ledger',
    ]) {
      expect(SQLITE_TABLES).toContain(table)
    }
  })
})

describe('InMemoryPairing', () => {
  test('mints a code that expires in the future', async () => {
    const pairing = new InMemoryPairing({ now: () => 1_000, ttlMs: 60_000 })
    const { code, expiresAt } = await pairing.create()
    expect(code).toBeTruthy()
    expect(expiresAt).toBe(61_000)
  })

  test('a code is redeemable exactly once', async () => {
    const pairing = new InMemoryPairing()
    const { code } = await pairing.create()
    expect(await pairing.consume(code)).toBe(true)
    expect(await pairing.consume(code)).toBe(false)
    expect(await pairing.consume('never-issued')).toBe(false)
  })

  test('an expired code is rejected', async () => {
    let now = 1_000
    const pairing = new InMemoryPairing({ now: () => now, ttlMs: 1_000 })
    const { code } = await pairing.create()
    now = 2_001
    expect(await pairing.consume(code)).toBe(false)
  })

  test('codes are unique even if the generator repeats', async () => {
    const pairing = new InMemoryPairing({ generate: () => 'SAME' })
    const first = await pairing.create()
    const second = await pairing.create()
    expect(first.code).not.toBe(second.code)
    expect(await pairing.consume(first.code)).toBe(true)
    expect(await pairing.consume(second.code)).toBe(true)
  })
})

describe('InMemoryCheckout', () => {
  test('mints a hosted checkout that expires in the future', async () => {
    const checkout = new InMemoryCheckout({ now: () => 1_000, ttlMs: 60_000 })
    const monthly = await checkout.create('monthly')
    expect(monthly.url).toMatch(/^https:\/\//)
    expect(monthly.url).toContain('monthly')
    expect(monthly.expiresAt).toBe(61_000)
  })

  test('monthly and yearly get distinct sessions', async () => {
    const checkout = new InMemoryCheckout()
    const monthly = await checkout.create('monthly')
    const yearly = await checkout.create('yearly')
    expect(yearly.url).toContain('yearly')
    expect(monthly.url).not.toBe(yearly.url)
  })

  test('mints a hosted portal session', async () => {
    const checkout = new InMemoryCheckout({ now: () => 1_000, ttlMs: 60_000 })
    const portal = await checkout.createPortal()
    expect(portal.url).toContain('/portal/')
    expect(portal.expiresAt).toBe(61_000)
  })
})

describe('InMemoryAccountProfile', () => {
  test('reads the seeded profile', async () => {
    const account = new InMemoryAccountProfile({ name: 'Ada', email: 'ada@example.com' })
    expect(await account.get()).toEqual({ name: 'Ada', email: 'ada@example.com' })
  })

  test('patches only the supplied fields', async () => {
    const account = new InMemoryAccountProfile({ name: 'Ada', email: 'ada@example.com' })
    expect(await account.update({ name: 'Ada Lovelace' })).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    })
    expect(await account.update({ email: 'ada@h1bot.app' })).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@h1bot.app',
    })
  })
})

describe('OpenAPI', () => {
  const spec = YAML.parse(
    readFileSync(join(import.meta.dir, '../openapi/api.yaml'), 'utf8'),
  ) as {
    paths: Record<string, Record<string, Record<string, unknown>>>
    components: {
      responses: Record<string, Record<string, unknown>>
      schemas: Record<string, Record<string, unknown>>
    }
  }

  test('POST /devices/pairing-codes is authenticated and returns a code', () => {
    const operation = spec.paths['/devices/pairing-codes']?.post
    expect(operation).toBeDefined()
    // No `security: []` override, so the document-wide bearerAuth applies.
    expect(operation?.security).toBeUndefined()

    const created = (operation?.responses ?? {}) as Record<string, Record<string, unknown>>
    const content = (created['201']?.content ?? {}) as Record<string, Record<string, unknown>>
    const schema = content['application/json']?.schema as { $ref: string } | undefined
    expect(schema?.$ref).toBe('#/components/schemas/PairingCode')
  })

  test('PairingCode requires exactly code and expiresAt', () => {
    const schema = spec.components.schemas.PairingCode
    expect(schema?.required).toEqual(['code', 'expiresAt'])
    const properties = schema?.properties as Record<string, unknown>
    expect(Object.keys(properties)).toHaveLength(2)
    expect(properties).toHaveProperty('code')
    expect(properties).toHaveProperty('expiresAt')
  })

  test('both pairing operations document 429 with Retry-After', () => {
    const tooMany = spec.components.responses.TooManyRequests
    expect(tooMany).toBeDefined()
    expect((tooMany?.headers ?? {}) as Record<string, unknown>).toHaveProperty('Retry-After')

    const content = (tooMany?.content ?? {}) as Record<string, Record<string, unknown>>
    const schema = content['application/json']?.schema as { $ref: string } | undefined
    expect(schema?.$ref).toBe('#/components/schemas/ApiError')
    const example = content['application/json']?.example as { code?: string } | undefined
    expect(example?.code).toBe('rate_limited')

    for (const path of ['/devices/pairing-codes', '/device/pair']) {
      const responses = (spec.paths[path]?.post?.responses ?? {}) as Record<
        string,
        Record<string, unknown>
      >
      expect(responses['429']?.$ref).toBe('#/components/responses/TooManyRequests')
    }
  })

  test('AuthSession still carries no pairingCode', () => {
    const schema = spec.components.schemas.AuthSession
    expect(schema?.required).toEqual(['accountId', 'accessToken', 'refreshToken'])
    expect(schema?.properties).not.toHaveProperty('pairingCode')
  })

  test('POST /billing/checkout-sessions is authenticated and returns a session', () => {
    const operation = spec.paths['/billing/checkout-sessions']?.post
    expect(operation).toBeDefined()
    // No `security: []` override, so the document-wide bearerAuth applies.
    expect(operation?.security).toBeUndefined()

    const body = operation?.requestBody as
      | { content: Record<string, { schema?: { $ref?: string } }> }
      | undefined
    expect(body?.content['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/CheckoutRequest',
    )

    const created = (operation?.responses ?? {}) as Record<string, Record<string, unknown>>
    const content = (created['201']?.content ?? {}) as Record<string, Record<string, unknown>>
    const schema = content['application/json']?.schema as { $ref: string } | undefined
    expect(schema?.$ref).toBe('#/components/schemas/CheckoutSession')
  })

  test('CheckoutRequest allows only monthly and yearly', () => {
    const schema = spec.components.schemas.CheckoutRequest
    expect(schema?.required).toEqual(['plan'])
    const properties = (schema?.properties ?? {}) as Record<string, { enum?: string[] }>
    expect(properties.plan?.enum).toEqual(['monthly', 'yearly'])
  })

  test('CheckoutSession requires url and expiresAt', () => {
    const schema = spec.components.schemas.CheckoutSession
    expect(schema?.required).toEqual(['url', 'expiresAt'])
    const properties = (schema?.properties ?? {}) as Record<string, unknown>
    expect(Object.keys(properties)).toHaveLength(2)
    expect(properties).toHaveProperty('url')
    expect(properties).toHaveProperty('expiresAt')
  })

  test('POST /billing/portal-sessions is authenticated and returns a session', () => {
    const operation = spec.paths['/billing/portal-sessions']?.post
    expect(operation).toBeDefined()
    // No `security: []` override, so the document-wide bearerAuth applies.
    expect(operation?.security).toBeUndefined()
    expect(operation?.requestBody).toBeUndefined()

    const created = (operation?.responses ?? {}) as Record<string, Record<string, unknown>>
    const content = (created['201']?.content ?? {}) as Record<string, Record<string, unknown>>
    const schema = content['application/json']?.schema as { $ref: string } | undefined
    expect(schema?.$ref).toBe('#/components/schemas/PortalSession')
  })

  test('PortalSession requires url and expiresAt', () => {
    const schema = spec.components.schemas.PortalSession
    expect(schema?.required).toEqual(['url', 'expiresAt'])
    const properties = (schema?.properties ?? {}) as Record<string, unknown>
    expect(Object.keys(properties)).toHaveLength(2)
    expect(properties).toHaveProperty('url')
    expect(properties).toHaveProperty('expiresAt')
  })

  test('GET and PATCH /account are authenticated profile operations', () => {
    const get = spec.paths['/account']?.get
    const patch = spec.paths['/account']?.patch
    expect(get).toBeDefined()
    expect(patch).toBeDefined()
    // No `security: []` override, so the document-wide bearerAuth applies.
    expect(get?.security).toBeUndefined()
    expect(patch?.security).toBeUndefined()

    const ok = (get?.responses ?? {}) as Record<string, Record<string, unknown>>
    const content = (ok['200']?.content ?? {}) as Record<string, Record<string, unknown>>
    const schema = content['application/json']?.schema as { $ref: string } | undefined
    expect(schema?.$ref).toBe('#/components/schemas/AccountProfile')

    const body = patch?.requestBody as
      | { content: Record<string, { schema?: { $ref?: string } }> }
      | undefined
    expect(body?.content['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/AccountProfileUpdate',
    )
  })

  test('AccountProfile requires name and email; the patch leaves both optional', () => {
    const profile = spec.components.schemas.AccountProfile
    expect(profile?.required).toEqual(['name', 'email'])
    const update = spec.components.schemas.AccountProfileUpdate
    expect(update?.required).toBeUndefined()
    const properties = (update?.properties ?? {}) as Record<string, unknown>
    expect(Object.keys(properties)).toHaveLength(2)
    expect(properties).toHaveProperty('name')
    expect(properties).toHaveProperty('email')
  })
})
