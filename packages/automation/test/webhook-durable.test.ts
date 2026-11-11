import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { SqliteTriggerDedupeStore } from '../src/index.js'
import { ACCOUNT, BOT, harness, signedWebhook } from './helpers.js'

/**
 * HX5 on the shipped path: a signed webhook is claimed in `trigger_dedupe`
 * before the workflow starts, so a replay — even in a new process on the same
 * database — never starts a second durable run.
 */

function registerTarget(h: ReturnType<typeof harness>): void {
  h.manager.registerWorkflow({
    id: 'wf_target',
    name: 'Target',
    accountId: ACCOUNT,
    runner: {
      botId: BOT,
      workspaceDir: 'D:/workspace',
      permissionLevel: 'workspace_write',
      model: { provider: 'test', model: 'test-model' },
    },
    steps: [{ kind: 'action', action: { type: 'set_variable', name: 'ran', value: true } }],
  })
  h.manager.registerTrigger({
    id: 'trg_hook',
    kind: 'webhook',
    name: 'Hook',
    accountId: ACCOUNT,
    workflowId: 'wf_target',
    path: '/hooks/x',
    secretKey: 'hook.secret',
  })
}

async function withDurableStore(db: Database) {
  const dedupeStore = new SqliteTriggerDedupeStore(db)
  const h = harness({ dedupeStore })
  await h.secrets.set('hook.secret', 'topsecret')
  registerTarget(h)
  return { h, dedupeStore }
}

describe('durable webhook delivery (HX5)', () => {
  test('claims the delivery in trigger_dedupe before starting the run', async () => {
    const db = new Database(':memory:')
    const { h, dedupeStore } = await withDurableStore(db)
    const request = await signedWebhook('topsecret', '{"hello":"world"}', undefined, 'delivery_1')

    const result = await h.manager.handleWebhook('trg_hook', request)

    expect(result).toMatchObject({ accepted: true, duplicate: false })
    const tasks = await h.runtime.listTasks()
    expect(tasks).toHaveLength(1)
    const row = dedupeStore.get('webhook:trg_hook:delivery_1')
    expect(row).toMatchObject({ outcome: 'started', taskId: tasks[0]!.id })
    expect(row?.runId).toBeDefined()
    db.close()
  })

  test('reports a redelivery as duplicate and starts no second task', async () => {
    const db = new Database(':memory:')
    const { h, dedupeStore } = await withDurableStore(db)
    const request = await signedWebhook('topsecret', '{}', undefined, 'delivery_2')

    await h.manager.handleWebhook('trg_hook', request)
    const replay = await h.manager.handleWebhook('trg_hook', request)

    expect(replay).toEqual({ accepted: false, duplicate: true })
    expect(await h.runtime.listTasks()).toHaveLength(1)
    expect(dedupeStore.get('webhook:trg_hook:delivery_2')?.outcome).toBe('started')
    db.close()
  })

  test('keeps the dedupe claim across a restart on the same database', async () => {
    const db = new Database(':memory:')
    const first = await withDurableStore(db)
    const request = await signedWebhook('topsecret', '{}', undefined, 'delivery_3')
    await first.h.manager.handleWebhook('trg_hook', request)
    expect(await first.h.runtime.listTasks()).toHaveLength(1)

    // A fresh manager and runtime, as after a process restart: the claim is durable.
    const second = await withDurableStore(db)
    const replay = await second.h.manager.handleWebhook('trg_hook', request)

    expect(replay).toEqual({ accepted: false, duplicate: true })
    expect(await second.h.runtime.listTasks()).toHaveLength(0)
    db.close()
  })

  test('falls back to the in-memory ledger when no dedupe store is configured', async () => {
    const h = harness()
    await h.secrets.set('hook.secret', 'topsecret')
    registerTarget(h)
    const request = await signedWebhook('topsecret', '{}', undefined, 'delivery_4')

    const first = await h.manager.handleWebhook('trg_hook', request)
    const second = await h.manager.handleWebhook('trg_hook', request)

    expect(first).toMatchObject({ accepted: true, duplicate: false })
    expect(second).toEqual({ accepted: false, duplicate: true })
    expect(await h.runtime.listTasks()).toHaveLength(1)
  })
})
