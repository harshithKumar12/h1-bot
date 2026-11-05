import { describe, expect, test } from 'bun:test'
import type { ExternalTriggerSource } from '../src/types.js'
import {
  ACCOUNT,
  BOT,
  NOW,
  OTHER_ACCOUNT,
  eventEnvelope,
  fixedLedger,
  harness,
  signedWebhook,
} from './helpers.js'

function setup(options: { flags?: { alwaysOn?: boolean }; clock?: { now: number } } = {}) {
  const h = harness({
    ...(options.flags === undefined ? {} : { flags: options.flags }),
    ...(options.clock === undefined ? {} : { clock: () => options.clock!.now }),
  })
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
  return h
}

function withEventTrigger() {
  const h = setup()
  h.manager.registerTrigger({
    id: 'trg_event',
    kind: 'event',
    name: 'On task done',
    accountId: ACCOUNT,
    workflowId: 'wf_target',
    eventTypes: ['task.done'],
    botId: BOT,
  })
  return h
}

async function withWebhook() {
  const h = setup()
  await h.secrets.set('hook.secret', 'topsecret')
  const trigger = h.manager.registerTrigger({
    id: 'trg_hook',
    kind: 'webhook',
    name: 'Hook',
    accountId: ACCOUNT,
    workflowId: 'wf_target',
    path: '/hooks/x',
    secretKey: 'hook.secret',
  })
  return { h, trigger }
}

function source(
  events: { id: string; occurredAt: number; payload: Record<string, unknown> }[],
): ExternalTriggerSource {
  return {
    id: 'inbox',
    async poll() {
      return events
    },
  }
}

describe('manual triggers', () => {
  test('fires a manual trigger and emits an event', async () => {
    const h = setup()
    const trigger = h.manager.registerTrigger({
      kind: 'manual',
      name: 'Run now',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
    })
    const run = await h.manager.fireManualTrigger(trigger.id, { source: 'test' })
    expect(run.status).toBe('done')
    expect(run.variables.ran).toBe(true)
    expect(h.events.list().map((event) => event.type)).toContain('automation.trigger.fired')
    await expect(h.manager.listTriggers(ACCOUNT)).resolves.toHaveLength(1)
  })

  test('is idempotent for the same key', async () => {
    const h = setup()
    const trigger = h.manager.registerTrigger({
      kind: 'manual',
      name: 'Run now',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
    })
    const first = await h.manager.fireManualTrigger(trigger.id, {}, 'once')
    const second = await h.manager.fireManualTrigger(trigger.id, {}, 'once')
    expect(second.taskId).toBe(first.taskId)
    expect(second.steps).toBe(0)
  })

  test('rejects the wrong kind and a disabled trigger', async () => {
    const h = setup()
    const schedule = h.manager.registerTrigger({
      kind: 'schedule',
      name: 'Cron',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      cron: '0 9 * * *',
    })
    await expect(h.manager.fireManualTrigger(schedule.id)).rejects.toMatchObject({
      code: 'invalid_definition',
    })

    const disabled = h.manager.registerTrigger({
      kind: 'manual',
      name: 'Off',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      enabled: false,
    })
    await expect(h.manager.fireManualTrigger(disabled.id)).rejects.toMatchObject({ code: 'trigger_disabled' })
  })

  test('refuses to register a trigger for an unknown workflow', async () => {
    const h = setup()
    expect(() =>
      h.manager.registerTrigger({
        id: 'trg_orphan',
        kind: 'manual',
        name: 'Orphan',
        accountId: ACCOUNT,
        workflowId: 'wf_missing',
      }),
    ).toThrow(/unknown workflow/)
    expect(h.manager.triggers.find('trg_orphan')).toBeUndefined()
  })

  test('gates trigger listing and firing', async () => {
    const h = setup()
    const trigger = h.manager.registerTrigger({
      kind: 'manual',
      name: 'Run now',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
    })
    h.entitlement.seed({
      accountId: ACCOUNT,
      plan: 'free',
      status: 'active',
      botLimit: 2,
      botsUsed: 0,
      deviceLimit: 2,
      trialEndsAt: null,
      periodEndsAt: null,
      features: { automation: false, integrations: false },
      updatedAt: 0,
    })
    await expect(h.manager.listTriggers(ACCOUNT)).rejects.toMatchObject({ code: 'automation_not_entitled' })
    await expect(h.manager.fireManualTrigger(trigger.id)).rejects.toMatchObject({ code: 'automation_not_entitled' })
  })
})

describe('event triggers', () => {
  test('runs matching events and passes the envelope into the workflow', async () => {
    const h = withEventTrigger()
    const outcomes = await h.manager.handleEvent(eventEnvelope('task.done', { reason: 'ok' }))
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]).toMatchObject({ triggerId: 'trg_event', kind: 'event' })
    expect(outcomes[0]?.run?.status).toBe('done')
  })

  test('ignores other event types, other bots and disabled triggers', async () => {
    const h = withEventTrigger()
    expect(await h.manager.handleEvent(eventEnvelope('task.failed'))).toEqual([])
    expect(await h.manager.handleEvent(eventEnvelope('task.done', {}, 'bot_other'))).toEqual([])

    const disabled = setup()
    disabled.manager.registerTrigger({
      id: 'trg_event',
      kind: 'event',
      name: 'Off',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      eventTypes: ['task.done'],
      enabled: false,
    })
    expect(await disabled.manager.handleEvent(eventEnvelope('task.done'))).toEqual([])
  })

  test('reports a gate failure as a skipped outcome', async () => {
    const h = withEventTrigger()
    h.entitlement.seed({
      accountId: ACCOUNT,
      plan: 'free',
      status: 'active',
      botLimit: 2,
      botsUsed: 0,
      deviceLimit: 2,
      trialEndsAt: null,
      periodEndsAt: null,
      features: { automation: false, integrations: false },
      updatedAt: 0,
    })
    const outcomes = await h.manager.handleEvent(eventEnvelope('task.done'))
    expect(outcomes[0]?.error).toMatchObject({ code: 'automation_not_entitled' })
    expect(h.events.list().map((event) => event.type)).toContain('automation.trigger.skipped')
  })
})

describe('webhook triggers', () => {
  test('accepts a signed delivery once and dedupes replays', async () => {
    const { h, trigger } = await withWebhook()
    const body = '{"hello":"world"}'
    const request = await signedWebhook('topsecret', body, undefined, 'delivery_1')

    const first = await h.manager.handleWebhook(trigger.id, request)
    expect(first).toMatchObject({ accepted: true, duplicate: false })
    expect(first.run?.status).toBe('done')

    const second = await h.manager.handleWebhook(trigger.id, request)
    expect(second).toEqual({ accepted: false, duplicate: true })
    expect(h.manager.triggers.get(trigger.id).kind).toBe('webhook')
  })

  test('accepts a seconds timestamp and non-JSON bodies', async () => {
    const { h, trigger } = await withWebhook()
    const nowSeconds = Math.floor(NOW / 1000)
    const request = await signedWebhook('topsecret', 'not json', nowSeconds)
    const first = await h.manager.handleWebhook(trigger.id, request)
    expect(first.accepted).toBe(true)
  })

  test('rejects bad signatures, missing headers and stale timestamps', async () => {
    const { h, trigger } = await withWebhook()
    const request = await signedWebhook('topsecret', '{}')
    await expect(
      h.manager.handleWebhook(trigger.id, {
        ...request,
        headers: { ...request.headers, 'x-h1bot-signature': 'sha256=deadbeef' },
      }),
    ).rejects.toMatchObject({ code: 'webhook_signature_invalid' })

    await expect(h.manager.handleWebhook(trigger.id, { body: '{}', headers: {} })).rejects.toMatchObject({
      code: 'webhook_signature_invalid',
    })

    const stale = await signedWebhook('topsecret', '{}', NOW - 10 * 60_000)
    await expect(h.manager.handleWebhook(trigger.id, stale)).rejects.toMatchObject({
      code: 'webhook_timestamp_invalid',
    })

    await expect(
      h.manager.handleWebhook(trigger.id, {
        body: '{}',
        headers: { 'x-h1bot-signature': 'sha256=x', 'x-h1bot-timestamp': 'soon' },
      }),
    ).rejects.toMatchObject({ code: 'webhook_timestamp_invalid' })
  })

  test('fails closed without a secret store or secret', async () => {
    const { h, trigger } = await withWebhook()
    const request = await signedWebhook('topsecret', '{}')
    await h.secrets.delete('hook.secret')
    await expect(h.manager.handleWebhook(trigger.id, request)).rejects.toMatchObject({
      code: 'webhook_signature_invalid',
    })

    const noSecrets = harness({ secrets: undefined })
    noSecrets.manager.registerWorkflow({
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
    const bare = noSecrets.manager.registerTrigger({
      kind: 'webhook',
      name: 'Bare',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      path: '/hooks/bare',
      secretKey: 'hook.secret',
    })
    await expect(
      noSecrets.manager.handleWebhook(bare.id, await signedWebhook('topsecret', '{}')),
    ).rejects.toMatchObject({ code: 'webhook_signature_invalid' })
  })

  test('rejects the wrong trigger kind and disabled triggers', async () => {
    const { h } = await withWebhook()
    const manual = h.manager.registerTrigger({
      kind: 'manual',
      name: 'Manual',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
    })
    await expect(
      h.manager.handleWebhook(manual.id, await signedWebhook('topsecret', '{}')),
    ).rejects.toMatchObject({ code: 'invalid_definition' })

    const disabled = h.manager.registerTrigger({
      kind: 'webhook',
      name: 'Off',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      path: '/hooks/off',
      secretKey: 'hook.secret',
      enabled: false,
    })
    await expect(
      h.manager.handleWebhook(disabled.id, await signedWebhook('topsecret', '{}')),
    ).rejects.toMatchObject({ code: 'trigger_disabled' })
  })
})

describe('tick: schedules', () => {
  test('fires a due schedule once', async () => {
    const clock = { now: Date.UTC(2026, 0, 15, 12, 0, 0) }
    const h = setup({ clock })
    h.manager.registerTrigger({
      id: 'trg_cron',
      kind: 'schedule',
      name: 'Every minute',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      cron: '* * * * *',
    })

    const first = await h.manager.tick(clock.now)
    expect(first.runs).toHaveLength(1)
    expect(first.runs[0]).toMatchObject({ triggerId: 'trg_cron', kind: 'schedule' })
    expect(first.runs[0]?.run?.status).toBe('done')
    expect(h.manager.triggers.get('trg_cron').kind).toBe('schedule')

    const second = await h.manager.tick(clock.now)
    expect(second.runs).toEqual([])
  })

  test('skips disabled triggers and reports gate failures per trigger', async () => {
    const clock = { now: Date.UTC(2026, 0, 15, 12, 0, 0) }
    const h = setup({ clock })
    h.manager.registerTrigger({
      id: 'trg_off',
      kind: 'schedule',
      name: 'Off',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      cron: '* * * * *',
      enabled: false,
    })
    expect((await h.manager.tick(clock.now)).runs).toEqual([])

    h.manager.registerTrigger({
      id: 'trg_cron',
      kind: 'schedule',
      name: 'On',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      cron: '* * * * *',
    })
    h.entitlement.seed({
      accountId: ACCOUNT,
      plan: 'free',
      status: 'active',
      botLimit: 2,
      botsUsed: 0,
      deviceLimit: 2,
      trialEndsAt: null,
      periodEndsAt: null,
      features: { automation: false, integrations: false },
      updatedAt: 0,
    })
    const result = await h.manager.tick(clock.now)
    expect(result.runs[0]?.error).toMatchObject({ code: 'automation_not_entitled' })
  })
})

describe('tick: external triggers', () => {
  test('polls a source, dedupes by event id and advances the cursor', async () => {
    const clock = { now: Date.UTC(2026, 0, 15, 12, 0, 0) }
    const h = setup({ clock })
    h.manager.registerExternalSource(
      source([
        { id: 'e1', occurredAt: clock.now, payload: { n: 1 } },
        { id: 'e2', occurredAt: clock.now, payload: { n: 2 } },
      ]),
    )
    h.manager.registerTrigger({
      id: 'trg_ext',
      kind: 'external',
      name: 'Inbox',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      sourceId: 'inbox',
      pollIntervalMs: 1000,
    })

    const first = await h.manager.tick(clock.now)
    expect(first.runs).toHaveLength(2)
    expect(first.runs.every((run) => run.run?.status === 'done')).toBe(true)

    clock.now += 500
    expect((await h.manager.tick(clock.now)).runs).toEqual([])
    clock.now += 1000
    expect((await h.manager.tick(clock.now)).runs).toEqual([]) // the source returns the same events
  })

  test('skips a delivery the ledger already claimed', async () => {
    const clock = { now: Date.UTC(2026, 0, 15, 12, 0, 0) }
    const h = harness({ clock: () => clock.now, ledger: fixedLedger(false) })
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
    h.manager.registerExternalSource(source([{ id: 'e1', occurredAt: clock.now, payload: {} }]))
    h.manager.registerTrigger({
      id: 'trg_ext',
      kind: 'external',
      name: 'Inbox',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      sourceId: 'inbox',
      pollIntervalMs: 1000,
    })
    expect((await h.manager.tick(clock.now)).runs).toEqual([])
  })

  test('reports unknown sources and polling failures', async () => {
    const clock = { now: Date.UTC(2026, 0, 15, 12, 0, 0) }
    const h = setup({ clock })
    h.manager.registerTrigger({
      id: 'trg_unknown',
      kind: 'external',
      name: 'Unknown',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      sourceId: 'missing',
      pollIntervalMs: 1000,
    })
    const unknown = await h.manager.tick(clock.now)
    expect(unknown.runs[0]?.error).toMatchObject({ code: 'not_found' })

    h.manager.registerExternalSource({
      id: 'broken',
      async poll() {
        throw new Error('upstream down')
      },
    })
    h.manager.registerTrigger({
      id: 'trg_broken',
      kind: 'external',
      name: 'Broken',
      accountId: ACCOUNT,
      workflowId: 'wf_target',
      sourceId: 'broken',
      pollIntervalMs: 1000,
    })
    const broken = await h.manager.tick(clock.now)
    expect(broken.runs.find((run) => run.triggerId === 'trg_broken')?.error).toMatchObject({
      code: 'tool_failed',
    })
  })

  test('rejects duplicate external sources', () => {
    const h = setup()
    const first = source([])
    h.manager.registerExternalSource(first)
    expect(() => h.manager.registerExternalSource(first)).toThrow(/already registered/)
  })
})
