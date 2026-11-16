import { describe, expect, test } from 'bun:test'
import {
  FatalError,
  InMemoryPermission,
  InMemorySecrets,
  SECRET_KEYS,
  isH1BotError,
  type ApprovalResult,
  type EventEnvelope,
  type HarnessStartOptions,
  type PermissionContext,
  type PermissionDecision,
  type PermissionPort,
  type ToolCall,
  type ToolCallResult,
} from '@h1bot/contracts'
import { createHarnessAdapter, type OpenCodeHarnessAdapter } from '../src/adapter.js'
import { defineOpenAICompatibleProvider } from '../src/provider/registry.js'
import type {
  CoreHost,
  CoreHostFactory,
  CoreHostFactoryInput,
  CoreSessionInput,
  ToolExecutor,
  VendorEvent,
} from '../src/types.js'
import { completionEvents, TEST_MODEL_ID, TEST_PROVIDER_ID, TEST_SECRET_KEY, testProviders } from './fixtures.js'

const API_KEY = 'sk-adapter-test-key-123456'

const baseStart: HarnessStartOptions = {
  taskId: 'task_1',
  botId: 'bot_1',
  goal: 'Read the notes',
  workspaceDir: 'D:/work/ws',
  model: { provider: TEST_PROVIDER_ID, model: TEST_MODEL_ID },
  permissionLevel: 'workspace_write',
}

class FakeHost implements CoreHost {
  readonly input: CoreHostFactoryInput
  started?: CoreSessionInput
  startError?: Error
  interruptCalls = 0
  closeCalls = 0

  constructor(input: CoreHostFactoryInput) {
    this.input = input
  }

  async start(session: CoreSessionInput): Promise<{ sessionId: string }> {
    this.started = session
    if (this.startError) throw this.startError
    return { sessionId: 'ses_1' }
  }

  emit(event: VendorEvent): void {
    this.input.onEvent(event)
  }

  async interrupt(): Promise<void> {
    this.interruptCalls += 1
  }

  async close(): Promise<void> {
    this.closeCalls += 1
  }
}

interface FakeCore {
  readonly hosts: FakeHost[]
  readonly factory: CoreHostFactory
}

function fakeCore(): FakeCore {
  const hosts: FakeHost[] = []
  return {
    hosts,
    factory: async (input) => {
      const host = new FakeHost(input)
      hosts.push(host)
      return host
    },
  }
}

interface Harness {
  readonly adapter: OpenCodeHarnessAdapter
  readonly core: FakeCore
  readonly secrets: InMemorySecrets
}

async function harness(
  options: {
    core?: FakeCore
    permission?: PermissionPort
    toolExecutor?: ToolExecutor
    providerOverrides?: Parameters<typeof createHarnessAdapter>[0]['providerOverrides']
    eventId?: () => string
    key?: string
  } = {},
): Promise<Harness> {
  const secrets = new InMemorySecrets()
  await secrets.set(TEST_SECRET_KEY, options.key ?? API_KEY)
  const core = options.core ?? fakeCore()
  const adapter = createHarnessAdapter({
    secrets,
    permission: options.permission ?? new InMemoryPermission(),
    providers: testProviders(),
    core: core.factory,
    ...(options.toolExecutor === undefined ? {} : { toolExecutor: options.toolExecutor }),
    ...(options.providerOverrides === undefined ? {} : { providerOverrides: options.providerOverrides }),
    ...(options.eventId === undefined ? {} : { eventId: options.eventId }),
  })
  return { adapter, core, secrets }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function payloadAt(events: readonly EventEnvelope[], index: number): Record<string, unknown> {
  const event = events[index]
  if (!event) throw new Error(`expected an event at index ${index}`)
  return event.payload as Record<string, unknown>
}

const stepStarted = (): VendorEvent => ({
  type: 'session.step.started',
  created: 1_000,
  data: { assistantMessageID: 'msg_1', agent: 'build' },
})
const textDelta = (delta = 'hello'): VendorEvent => ({
  type: 'session.text.delta',
  created: 1_001,
  data: { assistantMessageID: 'msg_1', ordinal: 0, delta },
})
const toolStarted = (id: string, name = 'read'): VendorEvent => ({
  type: 'session.tool.input.started',
  created: 1_002,
  data: { id, name },
})
const toolCalled = (id: string): VendorEvent => ({
  type: 'session.tool.called',
  created: 1_003,
  data: { id, input: { path: `${id}.txt` }, executed: true },
})
const toolSucceeded = (id: string): VendorEvent => ({
  type: 'session.tool.success',
  created: 1_004,
  data: { id, content: [{ type: 'text', text: `result ${id}` }] },
})
function complete(host: FakeHost): void {
  for (const event of completionEvents('msg_1')) host.emit(event)
}

const toolTriple = (id: string, name = 'read'): VendorEvent[] => [
  toolStarted(id, name),
  toolCalled(id),
  toolSucceeded(id),
]

describe('adapter lifecycle (H1)', () => {
  test('validates start options before touching secrets or the core', async () => {
    const { adapter, core } = await harness()

    await expect(adapter.start({ ...baseStart, taskId: '' })).rejects.toThrow(/taskId is required/)
    await expect(adapter.start({ ...baseStart, botId: '' })).rejects.toThrow(/botId is required/)
    await expect(adapter.start({ ...baseStart, goal: '   ' })).rejects.toThrow(/goal is required/)
    await expect(adapter.start({ ...baseStart, workspaceDir: 'relative/ws' })).rejects.toThrow(
      /workspaceDir must be absolute/,
    )

    expect(core.hosts).toHaveLength(0)
  })

  test('a missing key fails before the core starts', async () => {
    const core = fakeCore()
    const adapter = createHarnessAdapter({
      secrets: new InMemorySecrets(),
      permission: new InMemoryPermission(),
      providers: testProviders(),
      core: core.factory,
    })

    try {
      await adapter.start(baseStart)
      throw new Error('expected start to fail')
    } catch (error) {
      expect(isH1BotError(error)).toBe(true)
      expect((error as FatalError).code).toBe('missing_api_key')
    }
    expect(core.hosts).toHaveLength(0)
  })

  test('an unknown provider fails closed', async () => {
    const { adapter } = await harness()
    await expect(adapter.start({ ...baseStart, model: { provider: 'mystery', model: 'x' } })).rejects.toThrow(
      /Unknown model provider: mystery/,
    )
  })

  test('hands the core a resolved config, prompt and session identity', async () => {
    const { adapter, core } = await harness({
      providerOverrides: { [TEST_PROVIDER_ID]: { baseUrl: 'http://127.0.0.1:9999/v1', reasoningEffort: 'high' } },
    })
    const { runId } = await adapter.start({ ...baseStart, goal: 'Read the notes\nsecond line', instructions: 'Be careful' })
    expect(runId).toMatch(/^run_/)

    const host = core.hosts[0]
    expect(host).toBeDefined()
    expect(host?.started?.model).toEqual({
      provider: TEST_PROVIDER_ID,
      model: TEST_MODEL_ID,
      baseUrl: 'http://127.0.0.1:9999/v1',
    })
    expect(host?.started?.title).toBe('Read the notes')
    expect(host?.started?.prompt).toBe('<standing-instructions>\nBe careful\n</standing-instructions>\n\nRead the notes\nsecond line')
    expect(host?.started?.workspaceDir).toBe('D:/work/ws')

    const config = host?.input.config as {
      model: string
      providers: Record<string, { settings: Record<string, unknown>; models: Record<string, { settings?: Record<string, unknown> }> }>
    }
    expect(config.model).toBe(`${TEST_PROVIDER_ID}/${TEST_MODEL_ID}`)
    expect(config.providers[TEST_PROVIDER_ID]?.settings).toEqual({
      apiKey: API_KEY,
      baseURL: 'http://127.0.0.1:9999/v1',
    })
    expect(config.providers[TEST_PROVIDER_ID]?.models[TEST_MODEL_ID]?.settings).toEqual({
      reasoningEffort: 'high',
      parallelToolCalls: false,
    })

    expect(adapter.status(runId)).toBe('running')
    expect(adapter.isRunning(runId)).toBe(true)
  })

  test('a core start failure becomes a fatal error and releases the host', async () => {
    const core = fakeCore()
    const secrets = new InMemorySecrets()
    await secrets.set(TEST_SECRET_KEY, API_KEY)
    const adapter = createHarnessAdapter({
      secrets,
      permission: new InMemoryPermission(),
      providers: testProviders(),
      core: async (input) => {
        const host = await core.factory(input)
        ;(host as FakeHost).startError = new Error('vendor refused the session')
        return host
      },
    })

    try {
      await adapter.start(baseStart)
      throw new Error('expected start to fail')
    } catch (error) {
      expect(isH1BotError(error)).toBe(true)
      expect((error as FatalError).code).toBe('harness_start_failed')
      expect((error as Error).message).not.toContain(API_KEY)
    }

    const host = core.hosts[0]
    await tick()
    expect(host?.interruptCalls).toBe(1)
    expect(host?.closeCalls).toBe(1)
  })

  test('unknown run ids fail with a clear error', async () => {
    const { adapter } = await harness()
    await expect(
      adapter.callTool({ runId: 'run_missing', call: { name: 'read', input: {} } }),
    ).rejects.toThrow(/Unknown run: run_missing/)
    await expect(adapter.stream('run_missing', () => undefined)).rejects.toThrow(/Unknown run/)
  })

  test('registerProvider keeps the switch point open at runtime (H6)', async () => {
    const { adapter, core, secrets } = await harness()
    const returned = adapter.registerProvider(
      defineOpenAICompatibleProvider({
        id: 'local',
        label: 'Local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        defaultModel: 'plain',
        models: [{ id: 'plain', name: 'Plain', contextLimit: 4096, outputLimit: 1024 }],
      }),
    )
    expect(returned).toBe(adapter)

    await secrets.set(SECRET_KEYS.modelApiKey('local'), API_KEY)
    const { runId } = await adapter.start({
      ...baseStart,
      model: { provider: 'local', model: 'plain' },
    })
    expect(adapter.isRunning(runId)).toBe(true)
    const config = core.hosts[0]?.input.config as { model: string }
    expect(config.model).toBe('local/plain')
  })
})

describe('streaming into the event envelope (H4)', () => {
  test('replays buffered events, then streams live, with monotonic seq and deterministic ids', async () => {
    let id = 0
    const { adapter, core } = await harness({ eventId: () => `evt_${(id += 1)}` })
    const { runId } = await adapter.start(baseStart)
    const host = core.hosts[0] as FakeHost
    host.emit(stepStarted())
    host.emit(textDelta('first'))

    const seen: EventEnvelope[] = []
    const done = adapter.stream(runId, (event) => seen.push(event))

    host.emit(textDelta('second'))
    complete(host)
    await done

    expect(seen.map((event) => event.type)).toEqual(['step.start', 'agent.message', 'agent.message', 'agent.message', 'step.end', 'diagnostic', 'model_call'])
    expect(seen.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(seen.map((event) => event.id)).toEqual(['evt_1', 'evt_2', 'evt_3', 'evt_4', 'evt_5', 'evt_6', 'evt_7'])
    expect(seen.every((event) => event.taskId === 'task_1' && event.botId === 'bot_1')).toBe(true)
    expect(payloadAt(seen, 1).delta).toBe('first')
    expect(payloadAt(seen, 2).delta).toBe('second')
    expect(payloadAt(seen, 5).kind).toBe('execution.succeeded')

    expect(adapter.isRunning(runId)).toBe(false)
    expect(adapter.status(runId)).toBe('finished')
    await tick()
    expect(host.interruptCalls).toBe(1)
    expect(host.closeCalls).toBe(1)
  })

  test('aborting the stream stops reading but leaves the run alive', async () => {
    const { adapter, core } = await harness()
    const { runId } = await adapter.start(baseStart)
    const controller = new AbortController()
    const seen: EventEnvelope[] = []

    const done = adapter.stream(runId, (event) => seen.push(event), controller.signal)
    controller.abort()
    await done

    expect(seen).toHaveLength(0)
    expect(adapter.isRunning(runId)).toBe(true)
    expect(adapter.status(runId)).toBe('running')
    expect((core.hosts[0] as FakeHost).closeCalls).toBe(0)
  })

  test('events after a terminal outcome are ignored', async () => {
    const { adapter, core } = await harness()
    const { runId } = await adapter.start(baseStart)
    const host = core.hosts[0] as FakeHost

    complete(host)
    host.emit(textDelta('too late'))

    const seen: EventEnvelope[] = []
    await adapter.stream(runId, (event) => seen.push(event))
    expect(seen.map((event) => event.type)).toEqual(['agent.message', 'step.end', 'diagnostic', 'model_call'])
  })

  test('a long tool loop streams every call in order', async () => {
    const { adapter, core } = await harness()
    const { runId } = await adapter.start(baseStart)
    const host = core.hosts[0] as FakeHost

    const rounds = 120
    for (let index = 0; index < rounds; index += 1) {
      for (const event of toolTriple(`call_${index}`)) host.emit(event)
    }
    complete(host)

    const seen: EventEnvelope[] = []
    await adapter.stream(runId, (event) => seen.push(event))

    const calls = seen.filter((event) => event.type === 'tool.call')
    const results = seen.filter((event) => event.type === 'tool.result')
    expect(calls).toHaveLength(rounds)
    expect(results).toHaveLength(rounds)
    expect(payloadAt(calls, 0).name).toBe('read')
    expect(payloadAt(calls, rounds - 1).callId).toBe(`call_${rounds - 1}`)
    expect(seen.map((event) => event.seq)).toEqual(Array.from({ length: seen.length }, (_, index) => index + 1))
  })

  test('multiple runs stay isolated', async () => {
    const { adapter, core } = await harness()
    const first = await adapter.start(baseStart)
    const second = await adapter.start({ ...baseStart, taskId: 'task_2', botId: 'bot_2' })
    const firstHost = core.hosts[0] as FakeHost
    const secondHost = core.hosts[1] as FakeHost

    firstHost.emit(textDelta('only first'))
    complete(firstHost)
    secondHost.emit(textDelta('only second'))

    const firstEvents: EventEnvelope[] = []
    await adapter.stream(first.runId, (event) => firstEvents.push(event))
    expect(firstEvents.map((event) => event.type)).toEqual(['agent.message', 'agent.message', 'step.end', 'diagnostic', 'model_call'])
    expect(firstEvents.every((event) => event.taskId === 'task_1')).toBe(true)

    const secondEvents: EventEnvelope[] = []
    const secondDone = adapter.stream(second.runId, (event) => secondEvents.push(event))
    expect(secondEvents.map((event) => event.type)).toEqual(['agent.message'])
    complete(secondHost)
    await secondDone
    expect(secondEvents).toHaveLength(5)
    expect(secondEvents.every((event) => event.taskId === 'task_2' && event.botId === 'bot_2')).toBe(true)
  })

  test('a failed stream rejects with its classified retry hint and releases the host', async () => {
    const { adapter, core } = await harness()
    const { runId } = await adapter.start(baseStart)
    const host = core.hosts[0] as FakeHost
    host.emit({ type: 'session.step.failed', data: { error: { type: 'provider.internal', status: 429, retryAfterMs: 1500 } } })
    complete(host) // A late success cannot overwrite the failure.
    const seen: EventEnvelope[] = []
    await expect(adapter.stream(runId, (event) => seen.push(event))).rejects.toMatchObject({
      kind: 'retryable', code: 'model_endpoint_rate_limited', details: { status: 429, retryAfterMs: 1500 },
    })
    expect(seen.map((event) => event.type)).toEqual(['error'])
    expect(adapter.status(runId)).toBe('failed')
    await tick()
    expect(host.interruptCalls).toBe(1)
    expect(host.closeCalls).toBe(1)
  })
})

describe('stop (H1)', () => {
  test('stop finishes the run once, emits a diagnostic and closes the host', async () => {
    const { adapter, core } = await harness()
    const { runId } = await adapter.start(baseStart)
    const host = core.hosts[0] as FakeHost

    await adapter.stop(runId)
    await adapter.stop(runId)

    expect(adapter.isRunning(runId)).toBe(false)
    expect(adapter.status(runId)).toBe('stopped')

    const seen: EventEnvelope[] = []
    await expect(adapter.stream(runId, (event) => seen.push(event))).rejects.toThrow('interrupted before completion')
    expect(seen.map((event) => event.type)).toEqual(['diagnostic'])
    expect(seen[0]?.payload).toEqual({ kind: 'run.stopped' })

    await tick()
    expect(host.interruptCalls).toBe(1)
    expect(host.closeCalls).toBe(1)
  })

  test('stop of an unknown run is a no-op', async () => {
    const { adapter } = await harness()
    await expect(adapter.stop('run_missing')).resolves.toBeUndefined()
  })
})

describe('callTool through the permission engine (H5)', () => {
  test('checks permission, then reports honestly when no executor exists', async () => {
    const checks: ToolCall[] = []
    const permission: PermissionPort = {
      check: async (_context: PermissionContext, call: ToolCall): Promise<PermissionDecision> => {
        checks.push(call)
        return 'allow'
      },
      requestApproval: async (): Promise<ApprovalResult> => ({ requestId: 'a', outcome: 'approved', decidedAt: 0 }),
    }
    const { adapter } = await harness({ permission })
    const { runId } = await adapter.start(baseStart)

    const result = await adapter.callTool({ runId, call: { name: 'read', input: { path: 'notes.txt' } } })
    expect(checks.map((call) => call.name)).toEqual(['read'])
    expect(result.ok).toBe(false)
    expect(result.error).toContain('inside the agent loop')
  })

  test('a denied call never reaches the executor', async () => {
    let executions = 0
    const { adapter } = await harness({
      permission: new InMemoryPermission({ policy: () => 'deny' }),
      toolExecutor: {
        execute: async (): Promise<ToolCallResult> => {
          executions += 1
          return { ok: true }
        },
      },
    })
    const { runId } = await adapter.start(baseStart)

    const result = await adapter.callTool({ runId, call: { name: 'read', input: {} } })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('denied by policy')
    expect(executions).toBe(0)
  })

  test('an approved-but-rejected call reports the approval id', async () => {
    const { adapter } = await harness({
      permission: new InMemoryPermission({ policy: () => 'ask', autoDecide: () => 'rejected' }),
    })
    const { runId } = await adapter.start(baseStart)

    const result = await adapter.callTool({ runId, call: { name: 'shell', input: { command: 'ls' } } })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('rejected')
  })

  test('an injected executor runs the call and is memoised per idempotency key', async () => {
    const seen: Array<{ runId: string; taskId: string; botId: string; name: string }> = []
    const toolExecutor: ToolExecutor = {
      execute: async (run, call) => {
        seen.push({ ...run, name: call.name })
        return { ok: true, output: { echoed: call.input } }
      },
    }
    const { adapter } = await harness({ toolExecutor })
    const { runId } = await adapter.start(baseStart)
    const call = { name: 'read', input: { path: 'notes.txt' } }

    const first = await adapter.callTool({ runId, call, idempotencyKey: 'key-1' })
    const replay = await adapter.callTool({ runId, call, idempotencyKey: 'key-1' })
    const other = await adapter.callTool({ runId, call, idempotencyKey: 'key-2' })
    const noKey = await adapter.callTool({ runId, call })

    expect(first).toEqual({ ok: true, output: { echoed: { path: 'notes.txt' } } })
    expect(replay).toBe(first)
    expect(other.ok).toBe(true)
    expect(noKey.ok).toBe(true)
    expect(seen).toHaveLength(3)
    expect(seen[0]).toEqual({ runId, taskId: 'task_1', botId: 'bot_1', name: 'read' })
  })

  test('an executor failure is returned as ok:false without throwing', async () => {
    const { adapter } = await harness({
      toolExecutor: {
        execute: async () => {
          throw new Error('disk full')
        },
      },
    })
    const { runId } = await adapter.start(baseStart)
    await expect(adapter.callTool({ runId, call: { name: 'read', input: {} } })).resolves.toEqual({
      ok: false,
      error: 'disk full',
    })
  })
})
