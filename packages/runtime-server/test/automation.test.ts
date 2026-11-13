import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TEST_MODEL, createTestServer, waitFor, type TestServer } from './helpers.js'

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
      model: { provider: 'openai-compatible', model: TEST_MODEL.model },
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

  test('forwards runtime events to event triggers without looping', async () => {
    const target = await makeServer()
    const bot = await target.json<{ id: string }>('POST', '/api/bots', {
      name: 'Event bot',
    })
    const workflow = await createWorkflow(target, bot.id)
    const trigger = await target.json<{ id: string }>('POST', '/api/automation/triggers', {
      kind: 'event',
      name: 'When work finishes',
      workflowId: workflow.id,
      eventTypes: ['task.done'],
      botId: bot.id,
    })

    // An interactive task on the same bot finishes and its `task.done` is
    // forwarded into the event trigger.
    const task = await target.json<{ id: string }>('POST', '/api/tasks', {
      botId: bot.id,
      goal: 'Interactive work',
      todos: [{ title: 'Do the work' }],
    })
    await target.json('POST', `/api/tasks/${task.id}/start`)

    const feed = target.handle.automation.feed
    await waitFor(
      async () => feed.list().filter((event) => event.type === 'automation.trigger.fired').length,
      (count) => count >= 1,
      10_000,
    )
    // Give a potential retrigger loop time to show up before asserting absence.
    await new Promise((resolve) => setTimeout(resolve, 200))

    const fired = feed.list().filter((event) => event.type === 'automation.trigger.fired')
    expect(fired).toHaveLength(1)
    expect(fired[0]?.triggerId).toBe(trigger.id)

    // The workflow ran exactly once: its own `task.done` never retriggers it.
    const tasks = await target.runtime.listTasks({ botId: bot.id })
    expect(tasks.filter((entry) => entry.goal.startsWith('Workflow:'))).toHaveLength(1)
  })

  test('registers, lists and deletes a user template', async () => {
    const target = await makeServer()

    const created = await target.json<{ id: string; name: string }>('POST', '/api/automation/templates', {
      id: 'weekly-digest',
      name: 'Weekly digest',
      category: 'reporting',
      parameters: [{ name: 'team', description: 'Team name' }],
      goal: 'Summarise the week for {{team}}',
    })
    expect(created.id).toBe('weekly-digest')
    expect(created.name).toBe('Weekly digest')

    const all = await target.json<readonly { id: string }[]>('GET', '/api/automation/templates')
    expect(all.map((template) => template.id)).toContain('weekly-digest')
    // Built-ins are still there.
    expect(all.map((template) => template.id)).toContain('daily-inbox-triage')

    const byCategory = await target.json<readonly { id: string }[]>(
      'GET',
      '/api/automation/templates?category=reporting',
    )
    expect(byCategory.map((template) => template.id)).toEqual(['weekly-digest'])

    const deleted = await target.json<{ deleted: boolean }>(
      'DELETE',
      '/api/automation/templates/weekly-digest',
    )
    expect(deleted.deleted).toBe(true)
    const after = await target.json<readonly { id: string }[]>('GET', '/api/automation/templates')
    expect(after.map((template) => template.id)).not.toContain('weekly-digest')

    const missing = await target.request('DELETE', '/api/automation/templates/weekly-digest')
    expect(missing.status).toBe(400)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('template_not_found')
  })

  test('automation definitions survive a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-l2-restart-'))
    const dbPath = join(dir, 'runtime.sqlite')
    try {
      const first = await createTestServer({ dataDir: dir, dbPath, keepDataDir: true })
      try {
        const bot = await first.json<{ id: string }>('POST', '/api/bots', {
          name: 'Persist bot',
          workspaceDir: first.config.workspaceRoot,
        })
        const workflow = await createWorkflow(first, bot.id)
        await first.json('POST', '/api/automation/triggers', {
          kind: 'manual',
          name: 'Run now',
          workflowId: workflow.id,
        })
        await first.json('POST', '/api/automation/templates', {
          id: 'restart-template',
          name: 'Restart template',
          parameters: [],
          goal: 'Survive a restart',
        })
      } finally {
        await first.close()
      }

      const second = await createTestServer({ dataDir: dir, dbPath, keepDataDir: true })
      try {
        const workflows = await second.json<readonly { id: string; name: string }[]>(
          'GET',
          '/api/automation/workflows',
        )
        expect(workflows.map((entry) => entry.name)).toContain('Nightly tidy')

        const triggers = await second.json<readonly { name: string }[]>('GET', '/api/automation/triggers')
        expect(triggers.map((entry) => entry.name)).toContain('Run now')

        const templates = await second.json<readonly { id: string }[]>('GET', '/api/automation/templates')
        expect(templates.map((entry) => entry.id)).toContain('restart-template')
      } finally {
        await second.close()
      }
    } finally {
      // Bun on Windows can keep a handle on a disk-backed DB after close, so
      // cleanup is best-effort: the OS temp dir is the owner of last resort.
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch {
        // A leftover scratch directory must not fail the test.
      }
    }
  })
})

describe('read-only bots beyond the plan limit', () => {
  test('keeps the oldest bots writable and blocks new work on the extras', async () => {
    const target = await createTestServer({
      entitlement: {
        plan: 'free',
        status: 'active',
        botLimit: 2,
        deviceLimit: 2,
        features: { automation: false, integrations: false },
      },
    })
    server = target

    // Seed three bots directly: the HTTP route would (correctly) refuse the third.
    const model = { provider: 'openai-compatible', model: TEST_MODEL.model } as const
    for (const name of ['First bot', 'Second bot', 'Third bot']) {
      await target.runtime.createBot({ name, model })
    }
    const bots = await target.json<readonly { id: string }[]>('GET', '/api/bots')
    expect(bots).toHaveLength(3)
    const writable = bots[0]
    const readOnly = bots[2]
    if (writable === undefined || readOnly === undefined) throw new Error('bots missing')

    // The oldest bots stay writable.
    const task = await target.json<{ id: string; state: string }>('POST', '/api/tasks', {
      botId: writable.id,
      goal: 'Still allowed',
    })
    expect(task.state).toBe('queued')

    // Extras cannot take new work, and the error is explicit.
    const blocked = await target.request('POST', '/api/tasks', { botId: readOnly.id, goal: 'Not allowed' })
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('bot_read_only')

    // A pre-existing task on a read-only bot cannot be started or resumed…
    const existing = await target.runtime.createTask({
      botId: readOnly.id,
      goal: 'From before the limit',
      workspaceDir: target.config.workspaceRoot,
      permissionLevel: 'workspace_write',
      model,
    })
    for (const action of ['start', 'resume']) {
      const response = await target.request('POST', `/api/tasks/${existing.id}/${action}`)
      expect(response.status).toBe(403)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('bot_read_only')
    }

    // …but its history stays readable.
    const history = await target.json<{ id: string; state: string }>('GET', `/api/tasks/${existing.id}`)
    expect(history.id).toBe(existing.id)
  })
})
