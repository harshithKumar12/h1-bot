import { afterEach, describe, expect, test } from 'bun:test'
import { createTestServer, type TestServer } from './helpers.js'

/**
 * S7b: the loopback server's automation surface.
 *
 * Everything here goes through the real HTTP layer, the real entitlement cache
 * and the real `AutomationManager`; only the harness (model calls) is a double.
 * The same fake turns a workflow run into a durable task, so these tests also
 * prove that automation work reaches S4's runner.
 */

const BOT = 'bot_auto'

let server: TestServer | null = null

afterEach(async () => {
  if (server !== null) await server.close()
  server = null
})

async function makeServer(
  options: Parameters<typeof createTestServer>[0] = {},
): Promise<TestServer> {
  const created = await createTestServer(options)
  server = created
  if (options.entitlement === null) return created
  const bot = await created.json<{ id: string }>('POST', '/api/bots', {
    name: 'Automation bot',
    workspaceDir: created.config.workspaceRoot,
  })
  expect(bot.id).toBeTruthy()
  return created
}

async function createWorkflow(target: TestServer, botId: string): Promise<{ id: string }> {
  return target.json<{ id: string }>('POST', '/api/automation/workflows', {
    name: 'Nightly tidy',
    runner: {
      botId,
      workspaceDir: target.config.workspaceRoot,
      permissionLevel: 'workspace_write',
      model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    },
    steps: [
      { kind: 'action', action: { type: 'set_variable', name: 'ran', value: true } },
      { kind: 'action', action: { type: 'emit', eventType: 'automation.custom' } },
    ],
  })
}

describe('automation routes (S7b)', () => {
  test('registers a workflow and a trigger, then shows the routine in bootstrap', async () => {
    const target = await makeServer()
    const bot = await target.json<{ id: string }>('POST', '/api/bots', {
      name: 'Second bot',
      workspaceDir: target.config.workspaceRoot,
    })
    const workflow = await createWorkflow(target, bot.id)

    const trigger = await target.json<{ id: string; enabled: boolean; kind: string }>(
      'POST',
      '/api/automation/triggers',
      {
        kind: 'schedule',
        name: 'Every day at nine',
        workflowId: workflow.id,
        cron: '0 9 * * *',
      },
    )
    expect(trigger.kind).toBe('schedule')
    expect(trigger.enabled).toBe(true)

    const bootstrap = await target.json<{
      routines?: readonly { id: string; name: string; cadence: string; nextRun: string; state: string }[]
    }>('GET', '/api/bootstrap')
    expect(bootstrap.routines).toHaveLength(1)
    expect(bootstrap.routines?.[0]?.id).toBe(trigger.id)
    expect(bootstrap.routines?.[0]?.name).toBe('Every day at nine')
    expect(bootstrap.routines?.[0]?.cadence).toBe('Every day at 09:00')
    expect(bootstrap.routines?.[0]?.state).toBe('scheduled')
    expect(bootstrap.routines?.[0]?.nextRun).toMatch(/UTC$/)
  })

  test('pause and resume flip the routine state through the registry', async () => {
    const target = await makeServer()
    const bot = await target.json<{ id: string }>('POST', '/api/bots', {
      name: 'Second bot',
      workspaceDir: target.config.workspaceRoot,
    })
    const workflow = await createWorkflow(target, bot.id)
    const trigger = await target.json<{ id: string }>('POST', '/api/automation/triggers', {
      kind: 'manual',
      name: 'Run now',
      workflowId: workflow.id,
    })

    const paused = await target.json<{ state: string }>(
      'PATCH',
      `/api/automation/triggers/${trigger.id}`,
      { enabled: false },
    )
    expect(paused.state).toBe('paused')

    const bootstrap = await target.json<{ routines?: readonly { state: string }[] }>('GET', '/api/bootstrap')
    expect(bootstrap.routines?.[0]?.state).toBe('paused')

    const resumed = await target.json<{ state: string }>(
      'PATCH',
      `/api/automation/triggers/${trigger.id}`,
      { enabled: true },
    )
    expect(resumed.state).toBe('scheduled')
  })

  test('runs a workflow through the durable runner and records automation events', async () => {
    const target = await makeServer()
    const bot = await target.json<{ id: string }>('POST', '/api/bots', {
      name: 'Second bot',
      workspaceDir: target.config.workspaceRoot,
    })
    const workflow = await createWorkflow(target, bot.id)

    const run = await target.json<{ taskId: string; status: string; steps: number }>(
      'POST',
      `/api/automation/workflows/${workflow.id}/run`,
      { input: { source: 'test' } },
    )
    expect(run.status).toBe('done')
    expect(run.steps).toBe(2)

    const task = await target.json<{ id: string; state: string }>('GET', `/api/tasks/${run.taskId}`)
    expect(task.id).toBe(run.taskId)
    expect(task.state).toBe('done')

    const types = target.handle.automation.feed.list().map((event) => event.type)
    expect(types).toContain('automation.workflow.started')
    expect(types).toContain('automation.workflow.done')
  })

  test('fires a manual trigger and lists its templates', async () => {
    const target = await makeServer()
    const bot = await target.json<{ id: string }>('POST', '/api/bots', {
      name: 'Second bot',
      workspaceDir: target.config.workspaceRoot,
    })
    const workflow = await createWorkflow(target, bot.id)
    const trigger = await target.json<{ id: string }>('POST', '/api/automation/triggers', {
      kind: 'manual',
      name: 'Run now',
      workflowId: workflow.id,
    })

    const run = await target.json<{ status: string; taskId: string }>(
      'POST',
      `/api/automation/triggers/${trigger.id}/fire`,
      { payload: { hello: 'world' } },
    )
    expect(run.status).toBe('done')
    expect(run.taskId).toBeTruthy()

    const templates = await target.json<readonly { id: string }[]>('GET', '/api/automation/templates')
    expect(templates.length).toBeGreaterThan(0)
  })

  test('rejects an unpaired computer with a plan error and hides routines', async () => {
    const target = await makeServer({ entitlement: null })

    const response = await target.request('GET', '/api/automation/workflows')
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('account_required')

    const bootstrap = await target.json<{ routines?: unknown }>('GET', '/api/bootstrap')
    expect(bootstrap.routines).toBeUndefined()
  })

  test('fails closed when the plan does not include automation', async () => {
    const target = await makeServer({
      entitlement: { features: { automation: false, integrations: false } },
    })

    const response = await target.request('GET', '/api/automation/workflows')
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('automation_not_entitled')

    const bootstrap = await target.json<{ routines?: unknown }>('GET', '/api/bootstrap')
    expect(bootstrap.routines).toBeUndefined()
  })
})
