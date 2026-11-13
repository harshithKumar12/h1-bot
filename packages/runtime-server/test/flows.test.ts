import { describe, expect, test } from 'bun:test'
import { isAbsolute } from 'node:path'
import { SECRET_KEYS } from '@h1bot/contracts'
import type { BotView, TaskDetail, TaskSummary } from '../src/index.js'
import { TEST_MODEL, createTestServer, waitFor, type TestServer, type TestServerOptions } from './helpers.js'

async function withServer<T>(
  options: TestServerOptions,
  run: (server: TestServer) => Promise<T>,
): Promise<T> {
  const server = await createTestServer(options)
  try {
    return await run(server)
  } finally {
    await server.close()
  }
}

async function createBot(server: TestServer, name = 'Research Bot'): Promise<BotView> {
  return server.json<BotView>('POST', '/api/bots', { name })
}

describe('bots (G1/G2)', () => {
  test('creates, lists, edits and deletes a bot with durable workspace settings', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      expect(bot.name).toBe('Research Bot')
      expect(bot.initials).toBe('RB')
      expect(bot.status).toBe('idle')
      expect(bot.standingInstructions).toBe('')
      expect(isAbsolute(bot.workspaceDir)).toBe(true)
      expect(bot.workspaceDir).toContain(bot.id)
      expect(bot.model).toEqual({ provider: 'openai-compatible', model: TEST_MODEL.model })

      const listed = await server.json<BotView[]>('GET', '/api/bots')
      expect(listed.map((entry) => entry.id)).toEqual([bot.id])

      const custom = server.config.workspaceRoot
      const updated = await server.json<BotView>('PATCH', `/api/bots/${bot.id}`, {
        name: 'Renamed Bot',
        instructions: 'Always cite sources.',
        permissionLevel: 'read_only',
        workspaceDir: custom,
      })
      expect(updated.name).toBe('Renamed Bot')
      expect(updated.permissionLevel).toBe('read_only')
      expect(updated.standingInstructions).toBe('Always cite sources.')
      expect(updated.workspaceDir).toBe(custom)

      const fetched = await server.json<BotView>('GET', `/api/bots/${bot.id}`)
      expect(fetched.name).toBe('Renamed Bot')
      expect(await server.json<TaskSummary[]>('GET', `/api/bots/${bot.id}/tasks`)).toEqual([])

      const deleted = await server.json<{ deleted: boolean; botId: string }>(
        'DELETE',
        `/api/bots/${bot.id}`,
      )
      expect(deleted).toEqual({ deleted: true, botId: bot.id })

      const missing = await server.request('GET', `/api/bots/${bot.id}`)
      expect(missing.status).toBe(404)
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('unknown_bot')
    })
  })

  test('validates bot input', async () => {
    await withServer({}, async (server) => {
      const noName = await server.request('POST', '/api/bots', {})
      expect(noName.status).toBe(400)
      expect(((await noName.json()) as { error: { code: string } }).error.code).toBe('invalid_bot_name')

      const badPermission = await server.request('POST', '/api/bots', {
        name: 'Bot',
        permissionLevel: 'root',
      })
      expect(badPermission.status).toBe(400)

      const relativeWorkspace = await server.request('POST', '/api/bots', {
        name: 'Bot',
        workspaceDir: 'relative/folder',
      })
      expect(relativeWorkspace.status).toBe(400)
      expect(
        ((await relativeWorkspace.json()) as { error: { code: string } }).error.code,
      ).toBe('invalid_workspace')
    })
  })

  test('refuses a bot over the plan allowance and after the plan ends (A7)', async () => {
    await withServer({ entitlement: { botLimit: 1, botsUsed: 0 } }, async (server) => {
      await createBot(server)
      const response = await server.request('POST', '/api/bots', { name: 'Second Bot' })
      expect(response.status).toBe(403)
      const body = (await response.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('bot_limit_reached')
      expect(body.error.message).toContain('1 bots')
    })

    const now = Date.now()
    await withServer(
      { now, entitlement: { status: 'expired', periodEndsAt: now - 1 } },
      async (server) => {
        const response = await server.request('POST', '/api/bots', { name: 'Nope' })
        expect(response.status).toBe(403)
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
          'plan_expired',
        )
        // History stays readable even when new work is blocked.
        expect(await server.json<BotView[]>('GET', '/api/bots')).toEqual([])
      },
    )
  })
})

describe('model setup (F4)', () => {
  test('a fresh install refuses to start a task until a model is set up', async () => {
    await withServer({ configureModel: false }, async (server) => {
      const bot = await createBot(server)
      // The bot row keeps a placeholder so the durable runtime accepts it; the
      // UI renders it as "no model configured".
      expect(bot.model).toEqual({ provider: 'openai-compatible', model: 'unconfigured' })

      const response = await server.request('POST', '/api/tasks', { botId: bot.id, goal: 'Do it' })
      expect(response.status).toBe(409)
      const body = (await response.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('model_missing')
      expect(body.error.message).toBe('Set up a model in Settings before starting a task.')
      // Nothing reached the queue.
      expect(await server.json<unknown[]>('GET', '/api/tasks')).toEqual([])
    })
  })

  test('a saved model without a key is refused before the task exists', async () => {
    await withServer({ configureModel: false }, async (server) => {
      await server.json('PATCH', '/api/settings', {
        modelEndpoint: TEST_MODEL.endpoint,
        model: { model: TEST_MODEL.model },
      })
      const bot = await createBot(server)
      expect(bot.model).toEqual({ provider: 'openai-compatible', model: TEST_MODEL.model })

      const response = await server.request('POST', '/api/tasks', { botId: bot.id, goal: 'Do it' })
      expect(response.status).toBe(409)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'model_key_missing',
      )
      expect(await server.json<unknown[]>('GET', '/api/tasks')).toEqual([])
    })
  })
})

describe('tasks (H7)', () => {
  test('creates, runs and inspects a durable task', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Summarise the repo',
        todos: [{ title: 'Read the files' }, { title: 'Write a summary', detail: 'Be brief' }],
      })
      expect(task.state).toBe('queued')
      expect(task.botId).toBe(bot.id)
      expect(task.totalTodos).toBe(2)
      expect(task.doneTodos).toBe(0)
      expect(task.todos[1]?.detail).toBe('Be brief')
      expect(task.workspaceDir).toBe(bot.workspaceDir)

      const started = await server.json<TaskSummary>('POST', `/api/tasks/${task.id}/start`)
      expect(started.state).not.toBe('queued')

      const finished = await waitFor(
        () => server.json<TaskDetail>('GET', `/api/tasks/${task.id}`),
        (detail) => detail.state === 'done',
      )
      expect(finished.doneTodos).toBe(2)
      expect(finished.progress.state).toBe('done')
      expect(finished.steps.length).toBe(2)
      expect(finished.checkpoints.length).toBeGreaterThanOrEqual(2)

      const events = await server.json<Array<{ type: string; taskId: string }>>(
        'GET',
        `/api/tasks/${task.id}/events`,
      )
      const types = events.map((event) => event.type)
      expect(types).toContain('task.created')
      expect(types).toContain('step.start')
      expect(types).toContain('step.end')
      expect(types).toContain('agent.message')
      expect(events.every((event) => event.taskId === task.id)).toBe(true)

      const done = await server.json<TaskSummary[]>(
        'GET',
        `/api/tasks?botId=${bot.id}&state=done`,
      )
      expect(done.map((entry) => entry.id)).toEqual([task.id])

      const thread = await server.json<Record<string, unknown[]>>(
        'GET',
        `/api/bots/${bot.id}/thread`,
      )
      expect(thread[task.id]?.length).toBeGreaterThan(0)

      const sessions = await server.json<Record<string, TaskSummary[]>>('GET', '/api/sessions')
      expect(sessions[bot.id]?.map((entry) => entry.id)).toEqual([task.id])

      const active = await server.json<{ tasks: TaskSummary[]; bots: BotView[] }>(
        'GET',
        '/api/active',
      )
      expect(active.tasks).toEqual([])
      expect(active.bots.map((entry) => entry.id)).toEqual([bot.id])
      expect(active.bots[0]?.status).toBe('idle')
    })
  })

  test('validates task input and unknown ids', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const noBot = await server.request('POST', '/api/tasks', { goal: 'Do it' })
      expect(noBot.status).toBe(400)
      expect(((await noBot.json()) as { error: { code: string } }).error.code).toBe('invalid_bot')

      const noGoal = await server.request('POST', '/api/tasks', { botId: bot.id })
      expect(noGoal.status).toBe(400)

      const unknownBot = await server.request('POST', '/api/tasks', {
        botId: 'bot_missing',
        goal: 'Do it',
      })
      expect(unknownBot.status).toBe(404)

      const badTodo = await server.request('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Do it',
        todos: [{ detail: 'no title' }],
      })
      expect(badTodo.status).toBe(400)
      expect(((await badTodo.json()) as { error: { code: string } }).error.code).toBe('invalid_todos')

      expect((await server.request('GET', '/api/tasks/task_missing')).status).toBe(404)
      expect((await server.request('POST', '/api/tasks/task_missing/start')).status).toBe(404)
      expect((await server.request('POST', `/api/tasks/task_missing/pause`)).status).toBe(404)
    })
  })

  test('saves a checkpoint over the local API', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Checkpoint the work',
      })

      const saved = await server.json<{ checkpointId: string }>(
        'POST',
        `/api/tasks/${task.id}/checkpoints`,
        { stepId: 'step-1', label: 'midway', state: { step: 1 } },
      )
      expect(saved.checkpointId).toBeTruthy()

      const detail = await server.json<TaskDetail>('GET', `/api/tasks/${task.id}`)
      expect(detail.checkpoints.some((checkpoint) => checkpoint.id === saved.checkpointId)).toBe(true)

      const unknown = await server.request('POST', '/api/tasks/task_missing/checkpoints', { state: null })
      expect(unknown.status).toBe(404)
    })
  })

  test('edits todos, transitions state and rejects a revert without a checkpoint', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Draft a plan',
      })
      const edited = await server.json<TaskSummary>('PUT', `/api/tasks/${task.id}/todos`, {
        todos: [
          { title: 'Collect notes', status: 'done' },
          { title: 'Draft the plan' },
        ],
      })
      expect(edited.totalTodos).toBe(2)
      expect(edited.doneTodos).toBe(1)
      expect(await server.json<unknown[]>('GET', `/api/tasks/${task.id}/todos`)).toHaveLength(2)

      await server.runtime.transition(task.id, 'running')
      const paused = await server.json<TaskSummary>('POST', `/api/tasks/${task.id}/transition`, {
        to: 'paused',
      })
      expect(paused.state).toBe('paused')

      const noCheckpoint = await server.request('POST', `/api/tasks/${task.id}/revert`, {})
      expect(noCheckpoint.status).toBe(400)
      expect(
        ((await noCheckpoint.json()) as { error: { code: string } }).error.code,
      ).toBe('invalid_checkpoint')

      const badState = await server.request('POST', `/api/tasks/${task.id}/transition`, {
        to: 'exploded',
      })
      expect(badState.status).toBe(400)
      expect(((await badState.json()) as { error: { code: string } }).error.code).toBe('invalid_state')

      // Cancelling is terminal and stays readable.
      const cancelled = await server.json<TaskSummary>('POST', `/api/tasks/${task.id}/cancel`)
      expect(cancelled.state).toBe('cancelled')
    })
  })

  test('A7 blocks starting a task after the plan ends but leaves it readable', async () => {
    const now = Date.now()
    await withServer(
      { now, entitlement: { status: 'expired', periodEndsAt: now - 1 } },
      async (server) => {
        const bot = await server.runtime.createBot({
          name: 'Existing',
          model: { provider: 'openai-compatible', model: TEST_MODEL.model },
        })
        const task = await server.runtime.createTask({
          botId: bot.id,
          goal: 'Already queued',
          workspaceDir: server.config.workspaceRoot,
          permissionLevel: 'workspace_write',
          model: bot.model,
        })
        const response = await server.request('POST', `/api/tasks/${task.id}/start`)
        expect(response.status).toBe(403)
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
          'plan_expired',
        )

        const detail = await server.json<TaskDetail>('GET', `/api/tasks/${task.id}`)
        expect(detail.state).toBe('queued')

        // A queued task is still listed as active and in sessions.
        expect((await server.json<{ tasks: TaskSummary[] }>('GET', '/api/active')).tasks).toHaveLength(1)
      },
    )
  })

  test('is idempotent when given an idempotency key', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const first = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'One task only',
        idempotencyKey: 'idem-1',
      })
      const second = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'One task only',
        idempotencyKey: 'idem-1',
      })
      expect(second.id).toBe(first.id)
    })
  })
})

async function runningTask(server: TestServer): Promise<{ botId: string; taskId: string; workspaceDir: string }> {
  const bot = await createBot(server)
  const task = await server.json<TaskDetail>('POST', '/api/tasks', {
    botId: bot.id,
    goal: 'Needs a human',
  })
  await server.runtime.transition(task.id, 'running')
  return { botId: bot.id, taskId: task.id, workspaceDir: task.workspaceDir }
}

describe('approvals (G6/G7)', () => {
  test('lists a pending approval, records it on the task and decides it', async () => {
    await withServer({}, async (server) => {
      const { botId, taskId, workspaceDir } = await runningTask(server)
      const record = server.handle.approvals.gate.create(
        { botId, taskId, workspaceDir },
        { name: 'shell.exec', input: { command: 'rm -rf build' } },
        'Delete the build folder',
      )

      const waiting = await waitFor(
        () => server.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
        (detail) => detail.state === 'waiting_approval',
      )
      expect(waiting.approvals.map((approval) => approval.requestId)).toContain(record.id)
      expect(waiting.approvals[0]?.toolCall.name).toBe('shell.exec')
      expect(waiting.approvals[0]?.reason).toBe('Delete the build folder')

      const listed = await server.json<Array<{ requestId: string; botId: string }>>(
        'GET',
        `/api/approvals?botId=${botId}`,
      )
      expect(listed.map((approval) => approval.requestId)).toContain(record.id)

      const decided = await server.json<{ ok: boolean; outcome: string }>(
        'POST',
        `/api/tasks/${taskId}/approvals/${record.id}`,
        { outcome: 'approved' },
      )
      expect(decided).toEqual({ ok: true, taskId, requestId: record.id, outcome: 'approved' })

      const resumed = await waitFor(
        () => server.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
        (detail) => detail.state === 'running',
      )
      const approval = resumed.approvals.find((entry) => entry.requestId === record.id)
      expect(approval?.outcome).toBe('approved')

      // A second decision is refused rather than silently changing the answer.
      const duplicate = await server.request('POST', `/api/tasks/${taskId}/approvals/${record.id}`, {
        outcome: 'rejected',
      })
      expect(duplicate.status).toBe(409)
      expect(
        ((await duplicate.json()) as { error: { code: string } }).error.code,
      ).toBe('approval_already_resolved')

      const badOutcome = await server.request('POST', `/api/tasks/${taskId}/approvals/apr_x`, {
        outcome: 'maybe',
      })
      expect(badOutcome.status).toBe(400)
      expect(
        ((await badOutcome.json()) as { error: { code: string } }).error.code,
      ).toBe('invalid_outcome')

      // Pending approvals are also visible through the task approval route.
      const approvals = await server.json<Array<{ requestId: string }>>(
        'GET',
        `/api/tasks/${taskId}/approvals`,
      )
      expect(approvals.map((entry) => entry.requestId)).toContain(record.id)
    })
  })

  test('cancelling a task rejects everything still waiting for it', async () => {
    await withServer({}, async (server) => {
      const { botId, taskId, workspaceDir } = await runningTask(server)
      const record = server.handle.approvals.gate.create(
        { botId, taskId, workspaceDir },
        { name: 'shell.exec', input: { command: 'git push' } },
        'Push the branch',
      )
      await waitFor(
        () => server.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
        (detail) => detail.state === 'waiting_approval',
      )

      const cancelled = await server.json<TaskSummary>('POST', `/api/tasks/${taskId}/cancel`)
      expect(cancelled.state).toBe('cancelled')
      expect(server.handle.approvals.gate.get(record.id)?.status).toBe('rejected')
      expect(server.handle.approvals.pending({ taskId })).toEqual([])
    })
  })
})

describe('secrets and diagnostics (V4, P14/P15)', () => {
  test('stores secret values but only ever returns names', async () => {
    await withServer({}, async (server) => {
      const value = 'sk-super-secret-value'
      const saved = await server.json<{ saved: boolean; key: string }>('POST', '/api/secrets', {
        key: 'TEST_SECRET_NAME',
        value,
      })
      expect(saved).toEqual({ saved: true, key: 'TEST_SECRET_NAME' })

      const names = await server.json<string[]>('GET', '/api/secrets')
      expect(names).toContain('TEST_SECRET_NAME')
      expect(names).toContain(SECRET_KEYS.modelApiKey('openai-compatible'))
      expect(JSON.stringify(names)).not.toContain(value)

      const invalid = await server.request('POST', '/api/secrets', {
        key: '',
        value: 'x',
      })
      expect(invalid.status).toBe(400)
      expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe('invalid_secret')

      const deleted = await server.json<{ deleted: boolean }>('POST', '/api/secrets/delete', {
        key: 'TEST_SECRET_NAME',
      })
      expect(deleted.deleted).toBe(true)
      expect(await server.json<string[]>('GET', '/api/secrets')).toEqual([
        SECRET_KEYS.modelApiKey('openai-compatible'),
      ])
    })
  })

  test('diagnostics never contain the launch token or a secret value', async () => {
    await withServer({}, async (server) => {
      const value = 'sk-diagnostics-must-not-see-this'
      await server.json('POST', '/api/secrets', { key: 'TEST_SECRET_NAME', value })
      const bot = await createBot(server)
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Diagnose me',
      })
      await server.json('POST', `/api/tasks/${task.id}/start`)
      await waitFor(
        () => server.json<TaskDetail>('GET', `/api/tasks/${task.id}`),
        (detail) => detail.state === 'done',
      )

      const report = await server.json<{
        server: { instanceLock: { locked: boolean; pid: number | null }; port: number }
        runtime: { verify: { ok: boolean }; bots: number; tasks: Record<string, number> }
        guard: Record<string, unknown>
        entitlement: { plan: string | null }
        errors: unknown[]
      }>('GET', '/api/diagnostics')
      expect(report.server.instanceLock.locked).toBe(true)
      expect(report.server.instanceLock.pid).toBe(process.pid)
      expect(report.runtime.verify.ok).toBe(true)
      expect(report.runtime.bots).toBe(1)
      expect(report.runtime.tasks.done).toBe(1)
      expect(report.entitlement.plan).toBe('monthly')
      expect(report.guard).toHaveProperty('maxBodyBytes')

      const text = JSON.stringify(report)
      expect(text).not.toContain(server.token)
      expect(text).not.toContain(value)

      const exported = await server.json<{
        report: unknown
        secretNames: string[]
        bots: BotView[]
        events: Record<string, unknown[]>
      }>('GET', '/api/diagnostics/export')
      expect(exported.secretNames).toContain('TEST_SECRET_NAME')
      expect(exported.bots.map((entry) => entry.id)).toEqual([bot.id])
      expect(exported.events[task.id]?.length).toBeGreaterThan(0)
      const exportText = JSON.stringify(exported)
      expect(exportText).not.toContain(server.token)
      expect(exportText).not.toContain(value)
    })
  })

  test('pairing needs a configured control plane', async () => {
    await withServer({}, async (server) => {
      const response = await server.request('POST', '/api/pairing-code')
      expect(response.status).toBe(409)
      expect(
        ((await response.json()) as { error: { code: string } }).error.code,
      ).toBe('control_plane_unconfigured')
    })
  })
})

async function firstStreamText(
  url: string,
  token: string,
  until: string,
  timeoutMs = 3_000,
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body?.getReader()
    if (reader === undefined) throw new Error('no response body')
    let text = ''
    while (!text.includes(until)) {
      const { value, done } = await reader.read()
      if (done) break
      text += Buffer.from(value).toString('utf8')
    }
    await reader.cancel().catch(() => undefined)
    return text
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

describe('server-sent events (G8)', () => {
  test('task and event streams replay durable history', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Stream this',
      })

      const taskStream = await firstStreamText(
        `${server.url}/api/tasks/${task.id}/stream`,
        server.token,
        'event: task.created',
      )
      expect(taskStream).toContain(task.id)
      expect(taskStream).toContain(`event: task.created`)

      const botStream = await firstStreamText(
        `${server.url}/api/events/stream?botId=${bot.id}`,
        server.token,
        'event: task.created',
      )
      expect(botStream).toContain(task.id)
      expect(botStream).toContain('data: ')

      const missing = await server.request('GET', '/api/tasks/task_missing/stream')
      expect(missing.status).toBe(404)
    })
  })
})
