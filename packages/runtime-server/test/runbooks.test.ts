import { describe, expect, test } from 'bun:test'
import type { ToolCall } from '@h1bot/contracts'
import type { StepContext, StepOutcome, StepRunner } from '@h1bot/runtime'
import { OPENAI_COMPATIBLE_PROVIDER_ID } from '@h1bot/harness-adapter'
import type { RunbookRunView } from '../src/index.js'
import { TEST_MODEL, createTestServer, waitFor, type TestServer } from './helpers.js'

/**
 * The runbook routes drive real delegated child tasks through the runtime, so
 * these tests are the whole feature: catalog, plan, four approved phase
 * checkpoints, nine children that each end `done`, and a read-only child that is
 * refused a shell call before policy ever sees it.
 */

const PHASES = ['validate', 'build', 'review', 'ship'] as const
const GOAL = 'A waitlist landing page with a working sign-up form.'

async function boot(options: { readonly stepRunner?: StepRunner; readonly runbooks?: boolean } = {}): Promise<TestServer> {
  return createTestServer({
    ...(options.stepRunner === undefined ? {} : { stepRunner: options.stepRunner }),
    ...(options.runbooks === false ? {} : { env: { H1BOT_RUNBOOKS: '1' } }),
  })
}

async function createBot(server: TestServer): Promise<string> {
  const bot = await server.runtime.createBot({
    name: 'Runbook bot',
    model: { provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: TEST_MODEL.model },
  })
  return bot.id
}

function runView(server: TestServer, runId: string): Promise<RunbookRunView> {
  return server.json<RunbookRunView>('GET', `/api/runbooks/runs/${runId}`)
}

describe('skills catalog routes', () => {
  test('serves the catalog and the four runbooks when the flag is on', async () => {
    const server = await boot()
    try {
      const catalog = await server.json<{
        source: { repository: string; commit: string; license: string }
        roles: readonly { id: string; toolNeeds: readonly { need: string }[] }[]
        examples: readonly { id: string }[]
        runbooks: readonly { id: string; phases: readonly { steps: readonly { roleId: string; allowedTools: readonly string[] }[] }[] }[]
      }>('GET', '/api/skills/catalog')

      expect(catalog.source.commit).toMatch(/^[0-9a-f]{40}$/)
      expect(catalog.roles.length).toBeGreaterThan(0)
      expect(catalog.examples.length).toBeGreaterThan(0)
      expect(catalog.runbooks.map((runbook) => runbook.id)).toEqual([
        'startup-mvp',
        'enterprise-feature',
        'multi-channel-marketing',
        'incident-response',
      ])

      // Every role a runbook names is in the catalog the UI lists.
      const roleIds = new Set(catalog.roles.map((role) => role.id))
      for (const runbook of catalog.runbooks) {
        for (const phase of runbook.phases) {
          for (const step of phase.steps) expect(roleIds).toContain(step.roleId)
        }
      }

      const startup = catalog.runbooks[0]
      const scope = startup?.phases[0]?.steps[0]
      expect(scope?.allowedTools).toContain('read_file')
      expect(scope?.allowedTools).not.toContain('shell')

      const runbooks = await server.json<readonly { id: string }[]>('GET', '/api/runbooks')
      expect(runbooks.map((runbook) => runbook.id)).toEqual(catalog.runbooks.map((runbook) => runbook.id))
      expect(await server.json<readonly unknown[]>('GET', '/api/runbooks/runs')).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('is absent when the flag is off', async () => {
    const server = await boot({ runbooks: false })
    try {
      const response = await server.request('GET', '/api/skills/catalog')
      expect(response.status).toBe(404)
      const runbooks = await server.request('GET', '/api/runbooks')
      expect(runbooks.status).toBe(404)
    } finally {
      await server.close()
    }
  })
})

describe('Startup MVP run with a fake model', () => {
  test('runs nine delegated steps across four approved checkpoints', async () => {
    const server = await boot()
    try {
      const botId = await createBot(server)
      const started = await server.json<RunbookRunView>('POST', '/api/runbooks/startup-mvp/start', {
        botId,
        goal: GOAL,
      })
      expect(started.runbookId).toBe('startup-mvp')
      expect(started.status).toBe('running')
      expect(started.phases.map((phase) => phase.id)).toEqual([...PHASES])

      for (const phaseId of PHASES) {
        const waiting = await waitFor(
          () => runView(server, started.runId),
          (current) => current.pendingCheckpoint?.phaseId === phaseId,
          15_000,
        )
        expect(waiting.status).toBe('awaiting_checkpoint')
        const approved = await server.json<RunbookRunView>(
          'POST',
          `/api/runbooks/runs/${started.runId}/checkpoints/${phaseId}/approve`,
          { by: 'ada@example.com' },
        )
        expect(approved.pendingCheckpoint).toBeUndefined()
        expect(approved.phases.find((phase) => phase.id === phaseId)?.status).toBe('done')
      }

      const finished = await waitFor(
        () => runView(server, started.runId),
        (current) => current.status === 'done' || current.status === 'failed',
        15_000,
      )
      expect(finished.error).toBeUndefined()
      expect(finished.status).toBe('done')
      expect(finished.phases.map((phase) => phase.status)).toEqual(['done', 'done', 'done', 'done'])

      const steps = finished.phases.flatMap((phase) => phase.steps)
      expect(steps).toHaveLength(9)
      for (const step of steps) {
        expect(step.status).toBe('done')
        expect(step.childTaskId).toBeDefined()
      }
      expect(new Set(steps.map((step) => step.childTaskId)).size).toBe(9)

      // A read-only reviewer keeps the read family and nothing else.
      const review = steps.find((step) => step.id === 'review')
      expect(review?.permissionLevel).toBe('read_only')
      expect(review?.allowedTools).not.toContain('write_file')
      expect(review?.allowedTools).not.toContain('shell')

      const tasks = await server.runtime.listTasks()
      const children = tasks.filter((task) => task.parentId === finished.parentTaskId)
      expect(children).toHaveLength(9)
      for (const child of children) expect(child.state).toBe('done')
      const parent = await server.runtime.getTask(finished.parentTaskId)
      expect(parent?.state).toBe('done')
      expect(parent?.todos.filter((todo) => todo.status === 'done')).toHaveLength(9)
    } finally {
      await server.close()
    }
  }, 60_000)

  test('refuses a shell call from a read-only delegated child', async () => {
    const shellCall: ToolCall = { name: 'shell', input: { argv: ['git', 'push', '--force'] } }
    // The first step (scope) is read-only, so this call must die at the
    // delegation gate even though the permission port would allow it.
    const stepRunner: StepRunner = {
      async run(context: StepContext): Promise<StepOutcome> {
        context.useRun('run_test_denied')
        const result = await context.callTool(shellCall)
        return { result }
      },
    }
    const server = await boot({ stepRunner })
    try {
      const botId = await createBot(server)
      const started = await server.json<RunbookRunView>('POST', '/api/runbooks/startup-mvp/start', {
        botId,
        goal: GOAL,
      })

      const failed = await waitFor(
        () => runView(server, started.runId),
        (current) => current.status === 'failed',
        15_000,
      )
      expect(failed.error).toContain('outside the delegated allow-list')

      const scope = failed.phases[0]?.steps[0]
      expect(scope?.id).toBe('scope')
      expect(scope?.status).toBe('failed')
      expect(scope?.allowedTools).not.toContain('shell')

      const child = scope?.childTaskId === undefined ? null : await server.runtime.getTask(scope.childTaskId)
      expect(child?.state).toBe('failed')

      // Nothing after the refusal ran.
      const later = failed.phases.flatMap((phase) => phase.steps).filter((step) => step.id !== 'scope')
      expect(later.every((step) => step.status === 'pending')).toBe(true)
      const parent = await server.runtime.getTask(failed.parentTaskId)
      expect(parent?.state).toBe('failed')
    } finally {
      await server.close()
    }
  }, 60_000)

  test('cancel stops the run at the open checkpoint and nothing later starts', async () => {
    const server = await boot()
    try {
      const botId = await createBot(server)
      const started = await server.json<RunbookRunView>('POST', '/api/runbooks/startup-mvp/start', {
        botId,
        goal: GOAL,
      })
      const waiting = await waitFor(
        () => runView(server, started.runId),
        (current) => current.pendingCheckpoint?.phaseId === 'validate',
        15_000,
      )
      expect(waiting.status).toBe('awaiting_checkpoint')

      const cancelled = await server.json<RunbookRunView>(
        'POST',
        `/api/runbooks/runs/${started.runId}/cancel`,
      )
      expect(cancelled.status).toBe('cancelled')
      expect(cancelled.pendingCheckpoint).toBeUndefined()
      expect(cancelled.error).toBe('The run was cancelled.')
      expect(cancelled.phases[0]?.status).toBe('cancelled')
      expect(cancelled.phases[1]?.status).toBe('pending')

      // The phase loop is parked on the checkpoint's promise; it must not wake up
      // and mark the run rejected or carry on with the next phase.
      await Bun.sleep(50)
      const after = await runView(server, started.runId)
      expect(after.status).toBe('cancelled')
      expect(after.error).toBe('The run was cancelled.')
      expect(after.phases.slice(1).every((phase) => phase.status === 'pending')).toBe(true)

      const parent = await server.runtime.getTask(after.parentTaskId)
      expect(parent?.state).toBe('cancelled')
      // The phase that had run is closed as cancelled; every later step never started.
      const [firstPhase, ...restPhases] = after.phases
      expect(firstPhase?.steps.every((step) => step.status === 'done')).toBe(true)
      expect(restPhases.flatMap((phase) => phase.steps).every((step) => step.status === 'pending')).toBe(
        true,
      )

      // A cancelled run accepts no decision on the checkpoint it abandoned.
      const rejected = await server.request(
        'POST',
        `/api/runbooks/runs/${started.runId}/checkpoints/validate/approve`,
        { by: 'ada@example.com' },
      )
      expect(rejected.status).toBe(409)
    } finally {
      await server.close()
    }
  }, 60_000)
})
