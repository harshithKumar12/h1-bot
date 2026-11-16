import { describe, expect, test } from 'bun:test'
import {
  InMemoryCredentialBroker,
  InMemoryPermission,
  InMemorySecrets,
  type EventEnvelope,
  type HarnessStartOptions,
} from '@h1bot/contracts'
import { createHarnessAdapter } from '../src/adapter.js'
import type { CoreHost, CoreHostFactoryInput, VendorEvent } from '../src/types.js'
import { TEST_MODEL_ID, TEST_PROVIDER_ID, TEST_SECRET_KEY, testProviders } from './fixtures.js'

const API_KEY = 'sk-lease-test-key-abcdef123456'
const SECRET_KEY = TEST_SECRET_KEY

const start: HarnessStartOptions = {
  taskId: 'task_lease',
  botId: 'bot_lease',
  goal: 'Draft the reply',
  workspaceDir: 'D:/work/ws',
  model: { provider: TEST_PROVIDER_ID, model: TEST_MODEL_ID },
  permissionLevel: 'workspace_write',
}

/** A core that emits the given events after start, or never settles. */
function core(events: readonly VendorEvent[] | 'stay') {
  return async (input: CoreHostFactoryInput): Promise<CoreHost> => ({
    async start() {
      if (events !== 'stay') {
        queueMicrotask(() => {
          for (const event of events) input.onEvent(event)
        })
      }
      return { sessionId: 'ses_lease' }
    },
    async interrupt() {},
    async close() {},
  })
}

/** A core that emits the given events only when the test releases them. */
function controllableCore(events: readonly VendorEvent[]) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const factory = async (input: CoreHostFactoryInput): Promise<CoreHost> => ({
    async start() {
      void gate.then(() => {
        for (const event of events) input.onEvent(event)
      })
      return { sessionId: 'ses_lease' }
    },
    async interrupt() {},
    async close() {},
  })
  return { factory, release: () => release() }
}

const finishEvents: readonly VendorEvent[] = [
  { type: 'session.text.ended', created: 1, data: { assistantMessageID: 'm1', text: 'done' } },
  { type: 'session.step.ended', created: 2, data: { assistantMessageID: 'm1', finish: 'stop' } },
  { type: 'session.execution.succeeded', created: 2, data: {} },
]

describe('per-run credential lease (HX16)', () => {
  test('leases the provider key for one run and revokes it at finish', async () => {
    const broker = new InMemoryCredentialBroker({ secrets: { [SECRET_KEY]: API_KEY } })
    const secrets = new InMemorySecrets() // deliberately empty: the lease is the only source
    const controlled = controllableCore(finishEvents)
    const adapter = createHarnessAdapter({
      secrets,
      credentials: broker,
      permission: new InMemoryPermission(),
      providers: testProviders(),
      core: controlled.factory,
    })

    const run = await adapter.start(start)
    const active = await broker.activeLeases({ taskId: start.taskId })
    expect(active).toHaveLength(1)
    expect(active[0]!.secretKey).toBe(SECRET_KEY)
    expect(active[0]!.scope).toMatchObject({
      botId: start.botId,
      taskId: start.taskId,
      tool: 'model',
      purpose: 'model_call',
    })
    expect(active[0]!.scope.hosts?.every((host) => host.length > 0)).toBe(true)

    const events: EventEnvelope[] = []
    controlled.release()
    await adapter.stream(run.runId, (event) => events.push(event))

    expect(await broker.activeLeases({ taskId: start.taskId })).toHaveLength(0)
    expect(
      events.some(
        (event) =>
          event.type === 'diagnostic' &&
          (event.payload as { reason?: string }).reason === 'credential.lease_failed',
      ),
    ).toBe(false)
    expect(JSON.stringify(events)).not.toContain(API_KEY)
  })

  test('revokes the lease when the run is stopped instead of finishing', async () => {
    const broker = new InMemoryCredentialBroker({ secrets: { [SECRET_KEY]: API_KEY } })
    const adapter = createHarnessAdapter({
      secrets: new InMemorySecrets(),
      credentials: broker,
      permission: new InMemoryPermission(),
      providers: testProviders(),
      core: core('stay'),
    })

    const run = await adapter.start(start)
    expect(await broker.activeLeases({ taskId: start.taskId })).toHaveLength(1)

    await adapter.stop(run.runId)
    expect(await broker.activeLeases({ taskId: start.taskId })).toHaveLength(0)
  })

  test('falls back to SecretsPort and says so when no lease can be issued', async () => {
    const broker = new InMemoryCredentialBroker() // holds no secrets
    const secrets = new InMemorySecrets()
    await secrets.set(SECRET_KEY, API_KEY)
    const adapter = createHarnessAdapter({
      secrets,
      credentials: broker,
      permission: new InMemoryPermission(),
      providers: testProviders(),
      core: core(finishEvents),
    })

    const run = await adapter.start(start)
    expect(await broker.activeLeases({ taskId: start.taskId })).toHaveLength(0)

    const events: EventEnvelope[] = []
    await adapter.stream(run.runId, (event) => events.push(event))
    const diagnostic = events.find((event) => event.type === 'diagnostic')
    expect(diagnostic?.payload).toMatchObject({ reason: 'credential.lease_failed', provider: TEST_PROVIDER_ID })
    expect(JSON.stringify(events)).not.toContain(API_KEY)
  })
})
