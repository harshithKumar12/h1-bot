import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import {
  FatalError,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type NotificationDelivery,
  type NotificationMessage,
  type NotificationPort,
  type PolicyPlanStep,
  type ToolCall,
  type ToolCallRequest,
  type ToolCallResult,
} from '@h1bot/contracts'
import {
  DurableRuntime,
  type RuntimeTask,
  type StepContext,
  type StepOutcome,
  type StepRunner,
  type TodoInput,
} from '@h1bot/runtime'
import { InMemorySecretStore, TieredPolicy } from '@h1bot/safety'
import { signDecision } from '../../notifier/src/index.js'
import { DurableBudgetStore } from '../../runtime/src/budgets/durable-budget.js'
import { TodoGraph } from '../../runtime/src/scheduler/todo-graph.js'
import {
  BudgetedStepRunner,
  HarnessApprovalService,
  wireHarness,
  type HarnessBridge,
} from '../src/index.js'

/**
 * WP-H acceptance: a long-running agent, driven only by a fake clock.
 *
 * Every scenario uses a temp directory and a temp SQLite file, and never
 * sleeps, opens a socket or keeps a promise waiting for a human. Restart
 * scenarios close the runtime and reopen the same database, which is the same
 * thing the app does when the process dies.
 */

const HOUR = 60 * 60_000
const MINUTE = 60_000
const BASE_TIME = Date.UTC(2026, 0, 5, 9, 0, 0)

class TestClock {
  private current: number

  constructor(start: number = BASE_TIME) {
    this.current = start
  }

  readonly now = (): number => this.current

  advance(ms: number): number {
    this.current += ms
    return this.current
  }
}

class RecordingHarness implements HarnessPort {
  readonly calls: ToolCallRequest[] = []
  readonly stopped: string[] = []

  get callCount(): number {
    return this.calls.length
  }

  async start(_options: HarnessStartOptions): Promise<HarnessRun> {
    return { runId: 'run_unused' }
  }

  async stream(): Promise<void> {
    return undefined
  }

  async callTool(request: ToolCallRequest): Promise<ToolCallResult> {
    this.calls.push(request)
    return { ok: true, output: { ran: request.call.name } }
  }

  async stop(runId: string): Promise<void> {
    this.stopped.push(runId)
  }

  isRunning(_runId: string): boolean {
    return true
  }
}

class RecordingNotifications implements NotificationPort {
  readonly sent: NotificationMessage[] = []
  readonly deliveries: NotificationDelivery[] = []

  async send(message: NotificationMessage): Promise<readonly NotificationDelivery[]> {
    const delivery: NotificationDelivery = {
      deliveryId: `del_${this.deliveries.length + 1}`,
      channel: 'desktop',
      messageId: message.dedupeKey ?? `msg_${this.deliveries.length + 1}`,
      ok: true,
      at: message.createdAt,
    }
    this.sent.push(message)
    this.deliveries.push(delivery)
    return [delivery]
  }

  async list(filter?: { taskId?: string; requestId?: string }): Promise<readonly NotificationDelivery[]> {
    if (filter?.taskId === undefined && filter?.requestId === undefined) return this.deliveries
    return this.deliveries.filter((delivery, index) => {
      const message = this.sent[index]
      if (message === undefined) return false
      if (filter.taskId !== undefined && message.taskId !== filter.taskId) return false
      if (filter.requestId !== undefined && message.requestId !== filter.requestId) return false
      return true
    })
  }

  of(kind: NotificationMessage['kind']): readonly NotificationMessage[] {
    return this.sent.filter((message) => message.kind === kind)
  }
}

type StepScript = (context: StepContext, signal: AbortSignal) => Promise<StepOutcome>

/** Runs the test's script for whichever todo the runtime hands it. */
class ScriptedStepRunner implements StepRunner {
  private readonly scripts = new Map<string, StepScript>()
  readonly started: string[] = []

  on(title: string, script: StepScript): this {
    this.scripts.set(title, script)
    return this
  }

  async run(context: StepContext, signal: AbortSignal): Promise<StepOutcome> {
    this.started.push(context.todo.title)
    const script = this.scripts.get(context.todo.title)
    if (script === undefined) return {}
    return script(context, signal)
  }
}

const installCall = (name: string): ToolCall => ({
  name: 'shell',
  input: { argv: ['bun', 'add', name] },
})

const safeInstallCall = (name: string): ToolCall => ({
  name: 'shell',
  input: { argv: ['bun', 'add', '--ignore-scripts', name] },
})

const echoCall = (tag: string): ToolCall => ({
  name: 'shell',
  input: { argv: ['echo', tag] },
})

function callToolOnce(call: ToolCall, runId: string): StepScript {
  return async (context) => {
    context.useRun(runId)
    const result = await context.callTool(call)
    return { result }
  }
}

function loopCalls(total: number, runId: string): StepScript {
  return async (context) => {
    context.useRun(runId)
    let last: ToolCallResult | undefined
    for (let index = 1; index <= total; index += 1) {
      last = await context.callTool(echoCall(`tick-${index}`))
    }
    return { result: last }
  }
}

interface WorldOptions {
  /** Caps minted approval tokens; requests keep the 24h default. */
  readonly tokenTtlMs?: number
  readonly requestTtlMs?: number
}

/** One temp database, one runtime, closed and reopened across "restarts". */
class TestWorld {
  readonly clock = new TestClock()
  readonly harness = new RecordingHarness()
  readonly notifications = new RecordingNotifications()
  readonly steps = new ScriptedStepRunner()
  readonly policy: TieredPolicy
  readonly dir: string
  readonly dbPath: string
  readonly workspaceDir: string
  readonly secrets = new InMemorySecretStore()
  private readonly options: WorldOptions
  private runtimeImpl: DurableRuntime | null = null
  private budgetImpl: DurableBudgetStore | null = null
  private serviceImpl: HarnessApprovalService | null = null
  private bridgeImpl: HarnessBridge | null = null
  private botId = ''

  constructor(options: WorldOptions = {}) {
    this.options = options
    this.dir = mkdtempSync(join(tmpdir(), 'h1bot-wp-h-'))
    this.dbPath = join(this.dir, 'runtime.db')
    this.workspaceDir = join(this.dir, 'workspace')
    mkdirSync(this.workspaceDir, { recursive: true })
    this.policy = new TieredPolicy({
      pathDirs: [],
      now: this.clock.now,
      realPath: (target) => target,
    })
  }

  get runtime(): DurableRuntime {
    if (this.runtimeImpl === null) throw new Error('the runtime is not open')
    return this.runtimeImpl
  }

  get budget(): DurableBudgetStore {
    if (this.budgetImpl === null) throw new Error('the budget store is not open')
    return this.budgetImpl
  }

  get service(): HarnessApprovalService {
    if (this.serviceImpl === null) throw new Error('the approval service is not open')
    return this.serviceImpl
  }

  get bridge(): HarnessBridge {
    if (this.bridgeImpl === null) throw new Error('the harness bridge is not open')
    return this.bridgeImpl
  }

  async open(): Promise<this> {
    let budgeted: StepRunner | null = null
    const runtime = await DurableRuntime.open({
      dbPath: this.dbPath,
      harness: this.harness,
      policy: this.policy,
      secrets: this.secrets,
      ownerId: 'wp-h-acceptance',
      snapshotDir: join(this.dir, 'snapshots'),
      now: this.clock.now,
      stepRunner: {
        run: (context, signal) => (budgeted ?? this.steps).run(context, signal),
      },
      ...(this.options.tokenTtlMs === undefined && this.options.requestTtlMs === undefined
        ? {}
        : {
            approvalPolicy: {
              ...(this.options.tokenTtlMs === undefined ? {} : { tokenTtlMs: this.options.tokenTtlMs }),
              ...(this.options.requestTtlMs === undefined
                ? {}
                : { requestTtlMs: this.options.requestTtlMs }),
            },
          }),
    })
    this.runtimeImpl = runtime
    this.budgetImpl = new DurableBudgetStore(runtime.database, { now: this.clock.now })
    budgeted = new BudgetedStepRunner(this.steps, this.budgetImpl)
    this.serviceImpl = new HarnessApprovalService({
      runtime,
      notifications: this.notifications,
      policy: this.policy,
      now: this.clock.now,
    })
    this.bridgeImpl = wireHarness({
      runtime,
      approvals: this.serviceImpl,
      notifications: this.notifications,
      budget: this.budgetImpl,
      policy: this.policy,
      now: this.clock.now,
    })
    if (this.botId === '') {
      const bot = await runtime.createBot({
        name: 'Long runner',
        permissionLevel: 'workspace_write',
        model: { provider: 'openai-compatible', model: 'test-model' },
      })
      this.botId = bot.id
    }
    return this
  }

  async close(): Promise<void> {
    const runtime = this.runtimeImpl
    this.runtimeImpl = null
    this.budgetImpl = null
    this.serviceImpl = null
    this.bridgeImpl = null
    if (runtime !== null) await runtime.close()
  }

  async reopen(): Promise<this> {
    await this.close()
    return this.open()
  }

  async dispose(): Promise<void> {
    await this.close()
    try {
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    } catch {
      // Windows may keep the SQLite handle briefly; the temp dir is disposable.
    }
  }

  async createTask(todos: readonly TodoInput[], goal = 'long-running agent task'): Promise<RuntimeTask> {
    return this.runtime.createTask(
      {
        botId: this.botId,
        goal,
        workspaceDir: this.workspaceDir,
        permissionLevel: 'workspace_write',
        model: { provider: 'openai-compatible', model: 'test-model' },
      },
      { todos },
    )
  }
}

async function withWorld(options: WorldOptions, fn: (world: TestWorld) => Promise<void>): Promise<void> {
  const world = new TestWorld(options)
  await world.open()
  try {
    await fn(world)
  } finally {
    await world.dispose()
  }
}

/** Asserts a rejected promise is the named H1Bot fatal error, not a silence. */
async function expectFatalCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(FatalError)
    expect((error as FatalError).code).toBe(code)
    return
  }
  throw new Error(`expected a FatalError with code ${code}`)
}

async function parkTask(world: TestWorld, title: string, call: ToolCall, runId: string) {
  const task = await world.createTask([{ id: 'wait', title }])
  world.steps.on(title, callToolOnce(call, runId))
  const result = await world.runtime.runTask(task.id)
  expect(result.status).toBe('waiting_approval')
  const pending = await world.service.pending({ taskId: task.id })
  expect(pending).toHaveLength(1)
  const request = pending[0]
  return { task, request, result }
}

describe('WP-H long-running agent acceptance', () => {
  test('1. pre-flight bundle stores one durable row per distinct ask and is idempotent', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([{ id: 'plan', title: 'Plan the work' }])
      const plan: readonly PolicyPlanStep[] = [
        { id: 's1', title: 'install', calls: [installCall('left-pad')] },
        { id: 's2', title: 'install again', calls: [installCall('left-pad')] },
        { id: 's3', title: 'install another', calls: [installCall('right-pad')] },
        { id: 's4', title: 'test', calls: [{ name: 'shell', input: { argv: ['bun', 'test'] } }] },
      ]

      const first = await world.bridge.approvals.preflightBundle(task.id, plan)
      const second = await world.bridge.approvals.preflightBundle(task.id, plan)

      expect(first.asks).toHaveLength(2)
      expect(first.requests).toHaveLength(2)
      expect(first.bundleId).toBeDefined()
      expect(second.bundleId).toBe(first.bundleId)
      expect(second.requests.map((request) => request.id)).toEqual(first.requests.map((request) => request.id))

      const rows = await world.service.list({ taskId: task.id })
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => row.status === 'pending')).toBe(true)
      expect(rows.every((row) => row.bundleId === first.bundleId)).toBe(true)

      // Nothing was executed or parked: a bundle is a read of the plan, not a run.
      expect(world.harness.callCount).toBe(0)
      expect((await world.runtime.getTask(task.id))?.state).toBe('queued')

      // A bundle row has no run/step scope yet, so it cannot mint a token. This
      // is the documented WP-B gap: the runtime raises its own request when the
      // step actually runs.
      const [row] = rows
      await expectFatalCode(world.runtime.approve(task.id, row.id, 'approved', 'ada'), 'approval_scope_missing')
      expect((await world.service.get(row.id))?.status).toBe('pending')
    })
  })

  test('2. waits ten hours durably on the same step row without holding a promise', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Deploy the branch', installCall('left-pad'), 'run_wait')

      const parkedSteps = await world.runtime.listSteps(task.id)
      expect(parkedSteps).toHaveLength(1)
      const stepId = parkedSteps[0].id
      expect(parkedSteps[0].state).toBe('paused')

      for (let hour = 1; hour <= 10; hour += 1) {
        world.clock.advance(HOUR)
        const tick = await world.bridge.approvals.tick()
        // Nothing expires before the 24h request TTL and nothing runs while parked.
        expect(tick.expired).toHaveLength(0)
        const current = await world.runtime.getTask(task.id)
        expect(current?.state).toBe('waiting_approval')
        const steps = await world.runtime.listSteps(task.id)
        expect(steps).toHaveLength(1)
        expect(steps[0].id).toBe(stepId)
        expect(steps[0].state).toBe('paused')
        expect(world.harness.callCount).toBe(0)
      }

      // Ten ticks, one initial notification: a restart-free wait is not a retry storm.
      expect(world.notifications.of('approval.request')).toHaveLength(1)
      expect((await world.service.get(request.id))?.status).not.toBe('approved')

      await world.runtime.approve(task.id, request.id, 'approved', 'ada')
      const resumed = await world.runtime.runTask(task.id)

      expect(resumed.status).toBe('done')
      const finalSteps = await world.runtime.listSteps(task.id)
      expect(finalSteps).toHaveLength(1)
      expect(finalSteps[0].id).toBe(stepId)
      expect(finalSteps[0].state).toBe('done')
      expect(world.harness.callCount).toBe(1)
    })
  })

  test('3. notifies, reminds and escalates once, and the request stays open', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Pay the invoice', installCall('left-pad'), 'run_remind')

      const first = await world.bridge.approvals.tick()
      expect(first.notified).toHaveLength(1)
      expect(world.notifications.of('approval.request')).toHaveLength(1)

      world.clock.advance(31 * MINUTE)
      const reminded = await world.bridge.approvals.tick()
      expect(reminded.reminders).toHaveLength(1)
      expect(world.notifications.of('approval.reminder')).toHaveLength(1)

      world.clock.advance(2 * HOUR)
      const escalated = await world.bridge.approvals.tick()
      expect(escalated.escalations).toHaveLength(1)
      expect(world.notifications.of('approval.escalation')).toHaveLength(1)

      // A second tick at the same instant escalates nothing and sends nothing.
      const again = await world.bridge.approvals.tick()
      expect(again.reminders).toHaveLength(0)
      expect(again.escalations).toHaveLength(0)
      expect(again.expired).toHaveLength(0)
      expect(world.notifications.of('approval.request')).toHaveLength(1)
      expect(world.notifications.of('approval.reminder')).toHaveLength(1)
      expect(world.notifications.of('approval.escalation')).toHaveLength(1)

      const updated = await world.service.get(request.id)
      expect(updated?.status).toBe('escalated')
      expect(updated?.escalationLevel).toBe(1)
      expect((await world.service.pending({ taskId: task.id }))).toHaveLength(1)
      expect((await world.runtime.getTask(task.id))?.state).toBe('waiting_approval')
      expect(world.harness.callCount).toBe(0)
    })
  })

  test('4. a signed decision at hour 8 resumes at hour 10 and consumes the token once', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Release v2', installCall('left-pad'), 'run_signed')

      world.clock.advance(8 * HOUR)
      const decision = signDecision(
        { requestId: request.id, action: 'approve', expiresAt: world.clock.now() + MINUTE },
        world.service.signingKey,
      )

      // A tampered link is rejected and decides nothing.
      await expectFatalCode(
        world.bridge.approvals.decideSigned({
          taskId: task.id,
          decision: { ...decision, signature: 'a'.repeat(64) },
        }),
        'approval_decision_bad_signature',
      )
      expect((await world.service.get(request.id))?.status).toBe('pending')

      await world.bridge.approvals.decideSigned({ taskId: task.id, decision })
      expect((await world.service.get(request.id))?.status).toBe('approved')

      world.clock.advance(2 * HOUR)
      const resumed = await world.runtime.runTask(task.id)
      expect(resumed.status).toBe('done')
      expect(world.harness.callCount).toBe(1)

      const tokenRow = world.runtime.database.get<{ consumed_at: number | null }>(
        'SELECT consumed_at FROM approval_tokens WHERE request_id = ?',
        [request.id],
      )
      expect(tokenRow?.consumed_at).toBe(world.clock.now())
      const tokenCount = world.runtime.database.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM approval_tokens WHERE request_id = ?',
        [request.id],
      )
      expect(tokenCount?.count).toBe(1)

      // The work is done; replaying the task cannot spend the token again.
      const replay = await world.runtime.runTask(task.id)
      expect(replay.status).toBe('done')
      expect(world.harness.callCount).toBe(1)
    })
  })

  test('5. kill and restart mid-wait keeps the request and the parked step', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Migrate the database', installCall('left-pad'), 'run_restart')
      const stepId = (await world.runtime.listSteps(task.id))[0].id

      await world.close()
      await world.open()

      const recovery = await world.runtime.recoverInterrupted()
      expect(recovery.waitingApproval).toContain(task.id)
      expect(recovery.resumable).not.toContain(task.id)

      const request2 = await world.service.get(request.id)
      expect(request2?.status).toBe('pending')
      const steps = await world.runtime.listSteps(task.id)
      expect(steps).toHaveLength(1)
      expect(steps[0].id).toBe(stepId)
      expect(steps[0].state).toBe('paused')
      expect((await world.runtime.getTask(task.id))?.state).toBe('waiting_approval')
      expect(world.harness.callCount).toBe(0)

      world.clock.advance(10 * HOUR)
      await world.runtime.approve(task.id, request.id, 'approved', 'ada')
      const resumed = await world.runtime.runTask(task.id)

      expect(resumed.status).toBe('done')
      expect((await world.runtime.listSteps(task.id))[0].id).toBe(stepId)
      expect(world.harness.callCount).toBe(1)
    })
  })

  test('6. kill and restart mid-tool neither re-runs nor re-asks the tool', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([{ id: 'ship', title: 'Ship it' }])
      let crashed = false
      world.steps.on('Ship it', async (context) => {
        context.useRun('run_ship')
        const result = await context.callTool(installCall('left-pad'))
        if (!crashed) {
          crashed = true
          // The tool already ran and its side-effect ledger entry is `done`;
          // the process dies before the step is marked complete.
          throw new FatalError('simulated power loss after the tool ran', { code: 'simulated_crash' })
        }
        return { result }
      })

      expect((await world.runtime.runTask(task.id)).status).toBe('waiting_approval')
      const [request] = await world.service.pending({ taskId: task.id })
      await world.runtime.approve(task.id, request.id, 'approved', 'ada')
      const crashedRun = await world.runtime.runTask(task.id)
      expect(crashedRun.status).toBe('failed')
      expect(crashedRun.error?.code).toBe('simulated_crash')
      expect(world.harness.callCount).toBe(1)

      await world.close()
      await world.open()

      const rerun = await world.runtime.runTask(task.id)
      expect(rerun.status).toBe('done')
      // The step body ran three times (park, crash, resume), but the cached
      // side effect meant the tool itself only ever ran once.
      expect(world.steps.started.filter((title) => title === 'Ship it')).toHaveLength(3)
      expect(world.harness.callCount).toBe(1)
      expect(await world.service.pending({ taskId: task.id })).toHaveLength(0)
      const requests = await world.service.list({ taskId: task.id })
      expect(requests).toHaveLength(1)
      expect(requests[0].status).toBe('approved')
    })
  })

  test('7. expired and mismatched approval tokens are rejected, never swallowed', async () => {
    await withWorld({ tokenTtlMs: MINUTE }, async (world) => {
      // Expired token: approved at t0, token dies a minute later, resumed later.
      const expired = await parkTask(world, 'Deploy expired', installCall('left-pad'), 'run_expired')
      await world.runtime.approve(expired.task.id, expired.request.id, 'approved', 'ada')
      world.clock.advance(2 * MINUTE)
      const expiredRun = await world.runtime.runTask(expired.task.id)
      expect(expiredRun.status).toBe('failed')
      expect(expiredRun.error?.code).toBe('approval_token_expired')
      expect(world.harness.callCount).toBe(0)
      const expiredEvents = await world.runtime.history(expired.task.id)
      const rejection = expiredEvents.find((event: EventEnvelope) => event.type === 'approval.token_rejected')
      expect(rejection).toBeDefined()
      if (rejection === undefined) throw new Error('expected a rejection event')
      expect((rejection.payload as { reason?: string }).reason).toBe('expired')

      // Mismatched token: a different run incarnation claims an old token.
      const mismatchClock = world.clock.now() + HOUR
      world.clock.advance(HOUR)
      const mismatched = await parkTask(world, 'Deploy mismatched', installCall('right-pad'), 'run_mismatch')
      await world.runtime.approve(mismatched.task.id, mismatched.request.id, 'approved', 'ada')
      world.runtime.database.run('UPDATE tasks SET attempts = attempts + 1 WHERE id = ?', [mismatched.task.id])
      world.clock.advance(MINUTE)
      expect(world.clock.now()).toBeGreaterThan(mismatchClock)

      const mismatchRun = await world.runtime.runTask(mismatched.task.id)
      expect(mismatchRun.status).toBe('failed')
      expect(mismatchRun.error?.code).toBe('approval_token_mismatch')
      expect(world.harness.callCount).toBe(0)
      const mismatchEvents = await world.runtime.history(mismatched.task.id)
      const mismatchRejection = mismatchEvents.find(
        (event: EventEnvelope) => event.type === 'approval.token_rejected',
      )
      expect(mismatchRejection).toBeDefined()
      if (mismatchRejection === undefined) throw new Error('expected a mismatch rejection event')
      expect((mismatchRejection.payload as { reason?: string }).reason).toBe('mismatch')
    })
  })

  test('8. a request that times out fails closed and can never be approved', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Wait forever', installCall('left-pad'), 'run_timeout')
      await world.bridge.approvals.tick()

      world.clock.advance(25 * HOUR)
      const tick = await world.bridge.approvals.tick()
      expect(tick.expired).toHaveLength(1)

      const failed = await world.runtime.getTask(task.id)
      expect(failed?.state).toBe('failed')
      expect(failed?.lastError?.code).toBe('approval_expired')
      expect(world.harness.callCount).toBe(0)
      expect(await world.service.pending({ taskId: task.id })).toHaveLength(0)
      expect(world.notifications.of('approval.resolved')).toHaveLength(0)

      await expectFatalCode(world.runtime.approve(task.id, request.id, 'approved', 'ada'), 'approval_expired')
      const replay = await world.runtime.runTask(task.id)
      expect(replay.status).toBe('failed')
      expect(replay.error?.code).toBe('approval_expired')
      expect(world.harness.callCount).toBe(0)
      expect(await world.service.list({ taskId: task.id })).toHaveLength(1)
    })
  })

  test('9. bun add with scripts disabled is tier0; with install scripts it asks tier2', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([
        { id: 'safe', title: 'Install without scripts' },
        { id: 'risky', title: 'Install with scripts' },
        { id: 'verify', title: 'Run the tests' },
      ])
      world.steps.on('Install without scripts', callToolOnce(safeInstallCall('left-pad'), 'run_policy'))
      world.steps.on('Install with scripts', callToolOnce(installCall('right-pad'), 'run_policy'))
      world.steps.on(
        'Run the tests',
        callToolOnce({ name: 'shell', input: { argv: ['bun', 'test'] } }, 'run_policy'),
      )

      const parked = await world.runtime.runTask(task.id)
      expect(parked.status).toBe('waiting_approval')
      // HX8: the independent test run is not blocked by the parked install, so
      // the tier0 install and the tier0 test run both ran; only the scripted
      // install stopped to ask.
      expect(world.harness.callCount).toBe(2)

      const [request] = await world.service.pending({ taskId: task.id })
      expect(request.tool).toBe('shell')
      expect(request.tier).toBe('tier2')
      expect(request.reason).toContain('package_install_scripts')

      // "Why was this auto-approved?" reads the policy log.
      const why = await world.bridge.why.autoApproved(task.id)
      const auto = why.decisions.find((decision) => decision.decision === 'allow' && decision.autoApproved)
      expect(auto?.tier).toBe('tier0')

      await world.runtime.approve(task.id, request.id, 'approved', 'ada')
      const resumed = await world.runtime.runTask(task.id)
      expect(resumed.status).toBe('done')
      expect(world.harness.callCount).toBe(3)
    })
  })

  test('10. the budget stops a 100-iteration loop and the ledger survives a restart', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([{ id: 'loop', title: 'Loop forever' }], 'runaway loop')
      await world.budget.configure(task.id, { maxToolCalls: 100 }, world.clock.now(), task.id)
      world.steps.on('Loop forever', loopCalls(100, 'run_budget'))

      const failed = await world.runtime.runTask(task.id)
      expect(failed.status).toBe('failed')
      expect(failed.error?.code).toBe('budget_exceeded')
      expect(world.harness.callCount).toBe(99)
      expect((await world.bridge.budget.usage(task.id)).toolCalls).toBe(99)
      expect((await world.bridge.budget.limits(task.id)).maxToolCalls).toBe(100)

      await world.close()
      await world.open()

      expect((await world.bridge.budget.usage(task.id)).toolCalls).toBe(99)
      const rerun = await world.runtime.runTask(task.id)
      expect(rerun.status).toBe('failed')
      expect(rerun.error?.code).toBe('budget_exceeded')
      // A restart cannot reset a runaway loop: nothing else ran.
      expect(world.harness.callCount).toBe(99)
    })
  })

  test('11. durable cancel abandons the request; a restart does not resume or re-ask', async () => {
    await withWorld({}, async (world) => {
      const { task, request } = await parkTask(world, 'Cancel me', installCall('left-pad'), 'run_cancel')

      const aborted = await world.service.abandon(task.id)
      expect(aborted.task.state).toBe('cancelled')
      // Cancel settles the ask itself (S10 D2): it is no longer answerable, so
      // there is nothing left for the old reject pass to close.
      expect(aborted.rejected).toBe(0)

      const closed = await world.service.get(request.id)
      expect(closed?.status).toBe('expired')
      expect(closed?.decidedBy).toBe('timeout')
      expect(await world.service.pending({ taskId: task.id })).toHaveLength(0)
      expect(world.service.getRunState(task.id)?.pendingApprovalId).toBeUndefined()

      await world.close()
      await world.open()

      const recovery = await world.runtime.recoverInterrupted()
      expect(recovery.resumable).not.toContain(task.id)
      expect(recovery.waitingApproval).not.toContain(task.id)

      const replay = await world.runtime.runTask(task.id)
      expect(replay.status).toBe('cancelled')
      expect(world.harness.callCount).toBe(0)
      expect(world.steps.started).toHaveLength(1)
      expect(await world.service.list({ taskId: task.id })).toHaveLength(1)
    })
  })

  test('12. an independent branch completes while a dependency branch parks', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([
        { id: 'c', title: 'C: independent check' },
        { id: 'a', title: 'A: needs approval' },
        { id: 'b', title: 'B: depends on A', dependsOn: ['a'] },
      ])
      world.steps.on('C: independent check', async () => ({ result: 'checked' }))
      world.steps.on('A: needs approval', callToolOnce(installCall('left-pad'), 'run_branch'))
      world.steps.on('B: depends on A', async () => ({ result: 'deployed' }))

      const parked = await world.runtime.runTask(task.id)
      expect(parked.status).toBe('waiting_approval')
      expect(world.steps.started).toEqual(['C: independent check', 'A: needs approval'])

      const steps = await world.runtime.listSteps(task.id)
      expect(steps.find((step) => step.todoId === 'c')?.state).toBe('done')
      expect(steps.find((step) => step.todoId === 'a')?.state).toBe('paused')
      expect(steps.find((step) => step.todoId === 'b')).toBeUndefined()

      // The scheduler's (dependency-aware) view: only B is blocked.
      const current = await world.runtime.getTask(task.id)
      const graph = new TodoGraph(
        (current?.todos ?? []).map((todo) =>
          todo.id === 'b' ? { ...todo, dependsOn: ['a'] } : { ...todo },
        ),
      )
      expect(graph.validate()).toEqual({ ok: true })
      graph.pause('a', 'waiting_approval')
      expect(graph.ready()).toHaveLength(0)
      expect(graph.blocked()).toEqual([{ id: 'b', waitingOn: ['a'] }])

      const [request] = await world.service.pending({ taskId: task.id })
      await world.runtime.approve(task.id, request.id, 'approved', 'ada')
      const done = await world.runtime.runTask(task.id)

      expect(done.status).toBe('done')
      expect(world.steps.started.at(-1)).toBe('B: depends on A')
      expect(graph.complete('a')).toEqual(['b'])
      expect(world.harness.callCount).toBe(1)
    })
  })

  test('13. the plan is dry-run once at task start and bundled without parking the task', async () => {
    await withWorld({}, async (world) => {
      const task = await world.createTask([
        { id: 'mail', title: 'Email the customer', tools: ['shell'] },
        { id: 'wrap', title: 'Wrap up' },
      ])
      world.steps.on('Email the customer', async () => ({ result: 'drafted' }))
      world.steps.on('Wrap up', async () => ({ result: 'wrapped' }))

      const first = await world.runtime.runTask(task.id)
      // The ask is open for the whole run and the work still finishes: a
      // pre-flight bundle is a read of the plan, not a gate on the steps.
      expect(first.status).toBe('done')
      expect(world.steps.started).toEqual(['Email the customer', 'Wrap up'])
      expect(world.harness.callCount).toBe(0)

      const events = await world.runtime.history(task.id)
      const types = events.map((event) => event.type)
      expect(types.filter((type) => type === 'preflight.planned')).toHaveLength(1)
      expect(types.filter((type) => type === 'approval.bundle')).toHaveLength(1)
      // No step-level request: nothing was asked twice.
      expect(types).not.toContain('approval.request')

      const rows = await world.service.list({ taskId: task.id })
      expect(rows).toHaveLength(1)
      expect(rows[0]?.bundleId).toBeDefined()
      expect(rows[0]?.runId).toBeUndefined()
      expect(rows[0]?.stepId).toBeUndefined()

      // A second run is a no-op and a restart does not dry-run the plan again.
      await world.runtime.runTask(task.id)
      await world.reopen()
      const after = await world.runtime.history(task.id)
      expect(after.filter((event) => event.type === 'preflight.planned')).toHaveLength(1)
      expect(after.filter((event) => event.type === 'approval.bundle')).toHaveLength(1)
      expect(await world.service.list({ taskId: task.id })).toHaveLength(1)
    })
  })

  test('14. ten hours of clock time while parked loses no independent work', async () => {
    await withWorld({}, async (world) => {
      const parkedTask = await world.createTask([{ id: 'wait', title: 'Waiting on a human' }])
      world.steps.on('Waiting on a human', callToolOnce(installCall('left-pad'), 'run_waiting'))
      expect((await world.runtime.runTask(parkedTask.id)).status).toBe('waiting_approval')
      const [request] = await world.service.pending({ taskId: parkedTask.id })
      const parkedStep = (await world.runtime.listSteps(parkedTask.id)).find(
        (step) => step.todoId === 'wait',
      )

      // Independent work: one fresh task per hour, each an ordinary (allowed)
      // tool call, while the ask above stays open.
      const workers: RuntimeTask[] = []
      for (let hour = 1; hour <= 10; hour += 1) {
        const worker = await world.createTask([{ id: `hour-${hour}`, title: `Hour ${hour}` }])
        workers.push(worker)
        world.steps.on(`Hour ${hour}`, async (context) => {
          context.useRun(`run_hour_${hour}`)
          const result = await context.callTool(echoCall(`hour-${hour}`))
          return { result }
        })
        world.clock.advance(HOUR)
        expect((await world.runtime.runTask(worker.id)).status).toBe('done')
      }

      // The waiting task lost nothing: same request, same step row, no re-ask.
      const open = await world.service.pending({ taskId: parkedTask.id })
      expect(open.map((row) => row.id)).toEqual([request.id])
      const steps = await world.runtime.listSteps(parkedTask.id)
      expect(steps).toHaveLength(1)
      expect(steps[0]?.id).toBe(parkedStep?.id)
      expect((await world.runtime.getTask(parkedTask.id))?.state).toBe('waiting_approval')

      // Every independent task finished while the clock moved ten hours.
      for (const worker of workers) {
        expect((await world.runtime.getTask(worker.id))?.state).toBe('done')
        expect((await world.runtime.listSteps(worker.id)).every((step) => step.state === 'done')).toBe(true)
      }
      expect(world.harness.calls.map((call) => call.call.name)).toHaveLength(10)
      expect(world.clock.now()).toBeGreaterThanOrEqual(BASE_TIME + 10 * HOUR)
    })
  })
})
