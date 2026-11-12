import { describe, expect, test } from 'bun:test'
import { InMemoryPermission, InMemorySecrets, SECRET_KEYS } from '@h1bot/contracts'
import { createHarnessAdapter } from '../../harness-adapter/src/adapter.js'
import type { CoreHost, CoreHostFactoryInput, VendorEvent } from '../../harness-adapter/src/types.js'
import { SqliteAuditLog } from '../src/index.js'
import { fixture } from './helpers.js'

const API_KEY = 'sk-audit-test-key-abcdef123456'
const MODEL = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }

/**
 * HX11 on the real path: the harness adapter accumulates the run's text and
 * tokens, emits a redacted `model_call` event at finish, and the runtime turns
 * that event into a durable audit row.
 */
async function harnessWith(events: readonly VendorEvent[]) {
  const secrets = new InMemorySecrets()
  await secrets.set(SECRET_KEYS.modelApiKey('deepseek'), API_KEY)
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
  return createHarnessAdapter({ secrets, permission: new InMemoryPermission(), core })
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
    data: { assistantMessageID: 'msg_1', tokens: { input: 120, output: 30 } },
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
      expect(row.payload.model).toBe('deepseek-v4.1-flash')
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

  test('a run with no text and no tokens writes no row', async () => {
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
      expect(result.status).toBe('done')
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
