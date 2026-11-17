import { describe, expect, test } from 'bun:test'
import {
  InMemoryPermission,
  InMemorySecrets,
  type EventEnvelope,
  type HarnessStartOptions,
} from '@h1bot/contracts'
import { createHarnessAdapter } from '../src/adapter.js'
import type { CoreHost, CoreHostFactoryInput, VendorEvent } from '../src/types.js'
import { TEST_MODEL_ID, TEST_PROVIDER_ID, TEST_SECRET_KEY, testProviders } from './fixtures.js'

const API_KEY = 'sk-model-call-test-1234567890'

const start: HarnessStartOptions = {
  taskId: 'task_1',
  botId: 'bot_1',
  goal: 'Draft the reply',
  instructions: 'Be kind.',
  workspaceDir: 'D:/work/ws',
  model: { provider: TEST_PROVIDER_ID, model: TEST_MODEL_ID },
  permissionLevel: 'workspace_write',
}

async function adapterWith(events: readonly VendorEvent[]) {
  const secrets = new InMemorySecrets()
  await secrets.set(TEST_SECRET_KEY, API_KEY)
  let received: CoreHostFactoryInput | undefined
  const core = async (input: CoreHostFactoryInput): Promise<CoreHost> => {
    received = input
    return {
      async start() {
        queueMicrotask(() => {
          for (const event of events) input.onEvent(event)
        })
        return { sessionId: 'ses_1' }
      },
      async interrupt() {},
      async close() {},
    }
  }
  const adapter = createHarnessAdapter({
    secrets,
    permission: new InMemoryPermission(),
    providers: testProviders(),
    core,
  })
  return { adapter, input: () => received! }
}

describe('model_call event (HX11)', () => {
  test('emits one redacted event with the accumulated text and tokens', async () => {
    const { adapter } = await adapterWith([
      {
        type: 'session.text.ended',
        created: 1,
        data: { assistantMessageID: 'm1', text: `first part ${API_KEY}` },
      },
      { type: 'session.text.ended', created: 2, data: { assistantMessageID: 'm1', text: 'second part' } },
      {
        type: 'session.step.ended',
        created: 3,
        data: { assistantMessageID: 'm1', tokens: { inputTokens: 40, outputTokens: 12 } },
      },
      {
        type: 'session.step.ended',
        created: 4,
        data: { assistantMessageID: 'm1', finish: 'stop', tokens: { prompt: 5, completion: 3 } },
      },
      { type: 'session.execution.succeeded', created: 5, data: {} },
    ])

    const run = await adapter.start(start)
    const events: EventEnvelope[] = []
    await adapter.stream(run.runId, (event) => events.push(event))

    const calls = events.filter((event) => event.type === 'model_call')
    expect(calls).toHaveLength(1)
    const payload = calls[0]!.payload as Record<string, unknown>
    expect(payload.model).toBe(TEST_MODEL_ID)
    expect(payload.tokensIn).toBe(45)
    expect(payload.tokensOut).toBe(15)
    expect(payload.response).toBe('first part [redacted]\n\nsecond part')
    expect(JSON.stringify(payload)).not.toContain(API_KEY)
    expect(payload.durationMs).toBeGreaterThanOrEqual(0)
    // The prompt is the same text the host was given, redacted.
    expect(payload.prompt).toContain('Draft the reply')
    expect(payload.prompt).toContain('Be kind.')
  })

  test('emits nothing when the run produced neither text nor tokens', async () => {
    const { adapter } = await adapterWith([{ type: 'session.execution.succeeded', created: 1, data: {} }])
    const run = await adapter.start(start)
    const events: EventEnvelope[] = []
    await expect(adapter.stream(run.runId, (event) => events.push(event))).rejects.toThrow('empty or malformed response')
    expect(events.filter((event) => event.type === 'model_call')).toHaveLength(0)
  })
})
