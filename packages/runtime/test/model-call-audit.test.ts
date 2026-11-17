import { describe, expect, test } from 'bun:test'
import { InMemoryPermission, InMemorySecrets, SECRET_KEYS, type ModelRef } from '@h1bot/contracts'
import { createHarnessAdapter } from '../../harness-adapter/src/adapter.js'
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
} from '../../harness-adapter/src/provider/registry.js'
import type { CoreHost, CoreHostFactoryInput, VendorEvent } from '../../harness-adapter/src/types.js'
import { SqliteAuditLog } from '../src/index.js'
import { fixture } from './helpers.js'

const API_KEY = 'sk-audit-test-key-abcdef123456'
const MODEL_ID = 'test-model'
const MODEL: ModelRef = { provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: MODEL_ID }

/**
 * The adapter ships no provider of its own; a configured install registers the
 * single generic OpenAI-compatible endpoint the user saved in Settings (S10 run
 * 2, F4). These tests therefore register it explicitly.
 */
function providers(): ProviderRegistry {
  return new ProviderRegistry([
    defineOpenAICompatibleProvider({
      id: OPENAI_COMPATIBLE_PROVIDER_ID,
      label: 'OpenAI-compatible',
      baseUrl: 'https://model.example.test/v1',
      defaultModel: MODEL_ID,
      models: [{ id: MODEL_ID, name: MODEL_ID, contextLimit: 128_000, outputLimit: 8_192 }],
    }),
  ])
}

/**
 * HX11 on the real path: the harness adapter accumulates the run's text and
 * tokens, emits a redacted `model_call` event at finish, and the runtime turns
 * that event into a durable audit row.
 */
async function harnessWith(events: readonly VendorEvent[]) {
  const secrets = new InMemorySecrets()
  await secrets.set(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID), API_KEY)
  const core = async (_input: CoreHostFactoryInput): Promise<CoreHost> => ({
    async start() {
      // Emit after start resolves, the way a real session streams.
      queueMicrotask(() => {
        for (const event of events) _input.onEvent(event)
      })
      return { sessionId: 'ses_audit' }
    },
    async interrupt() {},
    async close() {},
  })
  return createHarnessAdapter({ secrets, permission: new InMemoryPermission(), core, providers: providers() })
}

const runEvents: readonly VendorEvent[] = [
  {
    type: 'session.text.ended',
    created: 1_000,
    data: { assistantMessageID: 'msg_1', text: `Here is the plan using ${API_KEY}` },
  },
  {
    type: 'session.step.ended',
    created: 1_001,
    data: { assistantMessageID: 'msg_1', finish: 'stop', tokens: { input: 120, output: 30 } },
  },
  { type: 'session.execution.succeeded', created: 1_002, data: {} },
]

describe('model_call audit rows (HX11)', () => {
  test('a finished harness run writes one redacted model_call row', async () => {
    const harness = await harnessWith(runEvents)
    const f = await fixture({ harness })
    try {
      const bot = await f.runtime.createBot({ name: 'Audited bot', model: MODEL })
      const task = await f.runtime.createTask({
        botId: bot.id,
        goal: 'Draft the reply',
        workspaceDir: f.workspace,
        permissionLevel: 'workspace_write',
        model: MODEL,
      })

      const result = await f.runtime.runTask(task.id)
      expect(result.status).toBe('done')

      const audit = new SqliteAuditLog(f.runtime.database)
      const rows = audit.query({ taskId: task.id, type: 'model_call' })
      expect(rows).toHaveLength(1)
      const row = rows[0]!
      expect(row.type).toBe('model_call')
      if (row.type !== 'model_call') throw new Error('unreachable')
      expect(row.payload.model).toBe(MODEL_ID)
      expect(row.payload.tokensIn).toBe(120)
      expect(row.payload.tokensOut).toBe(30)
      expect(row.payload.response).toContain('Here is the plan')
      expect(row.payload.response).not.toContain(API_KEY)
      expect(row.payload.prompt).not.toContain(API_KEY)
      expect(row.runId).toBeDefined()
    } finally {
      await f.close()
    }
  })

  test('an invalid run with no text and no tokens fails without an audit row', async () => {
    const harness = await harnessWith([{ type: 'session.execution.succeeded', created: 1, data: {} }])
    const f = await fixture({ harness })
    try {
      const bot = await f.runtime.createBot({ name: 'Quiet bot', model: MODEL })
      const task = await f.runtime.createTask({
        botId: bot.id,
        goal: 'Do nothing',
        workspaceDir: f.workspace,
        permissionLevel: 'workspace_write',
        model: MODEL,
      })
      const result = await f.runtime.runTask(task.id)
      expect(result.status).toBe('failed')
      expect((await f.runtime.getTask(task.id))?.lastError?.code).toBe('model_endpoint_invalid_response')
      const rows = new SqliteAuditLog(f.runtime.database).query({
        taskId: task.id,
        type: 'model_call',
      })
      expect(rows).toHaveLength(0)
    } finally {
      await f.close()
    }
  })
})
