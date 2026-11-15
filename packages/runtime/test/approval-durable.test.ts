import { describe, expect, test } from 'bun:test'
import {
  InMemoryHarness,
  InMemoryPermission,
  NeedsApprovalError,
  hashToolArgs,
  verifyScopedToken,
} from '@h1bot/contracts'
import type {
  EventEnvelope,
  HarnessPort,
  HarnessRun,
  HarnessStartOptions,
  ToolCallRequest,
  ToolCallResult,
} from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import {
  ApprovalService,
  DurableApprovalStore,
  approvalDatabase,
} from '../src/index.js'
import type { ApprovalRequestInput, DurableRuntime } from '../src/index.js'
import {
  cleanupDir,
  fixture,
  makeTempDir,
  makeWorkspace,
  openRuntime,
  seedTask,
  todos,
} from './helpers.js'

const TEST_KEY = 'test-approval-signing-key-0123456789abcdef'

class CountingHarness implements HarnessPort {
  effects = 0
  private readonly inner = new InMemoryHarness()

  start(options: HarnessStartOptions): Promise<HarnessRun> {
    return this.inner.start(options)
  }

  stream(
    runId: string,
    handler: (event: EventEnvelope) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.inner.stream(runId, handler, signal)
  }

  callTool(request: ToolCallRequest): Promise<ToolCallResult> {
    this.effects += 1
    return this.inner.callTool(request)
  }

  stop(runId: string): Promise<void> {
    return this.inner.stop(runId)
  }

  isRunning(runId: string): boolean {
    return this.inner.isRunning(runId)
  }
}

/** The store/service over the runtime's own database, with a fixed key. */
function approvals(runtime: DurableRuntime, now?: () => number) {
  const store = new DurableApprovalStore({
    db: approvalDatabase(runtime.database),
    signingKey: TEST_KEY,
    ...(now === undefined ? {} : { now }),
  })
  const service = new ApprovalService({
    store,
    db: approvalDatabase(runtime.database),
    ...(now === undefined ? {} : { now }),
  })
  return { store, service }
}

function requestInput(overrides: Partial<ApprovalRequestInput> = {}): ApprovalRequestInput {
  const args = { cmd: 'ls' }
  return {
    taskId: 'task-1',
    botId: 'bot-1',
    runId: 'task-1:1',
    stepId: 'step-1',
    tool: 'shell',
    args,
    argsHash: hashToolArgs(args),
    tier: 'tier2',
    riskSummary: 'reads the workspace',
    proposedOutcome: 'Run shell with ls',
    reason: 'needs a human',
    ...overrides,
  }
}

const SCOPE = {
  runId: 'task-1:1',
  stepId: 'step-1',
  tool: 'shell',
  argsHash: hashToolArgs({ cmd: 'ls' }),
}

describe('durable approvals (HX1/HX2/HX7)', () => {
  test('an approved request resumes the paused step and consumes the token', async () => {
    const harness = new CountingHarness()
    const permission = new InMemoryPermission({ policy: () => 'ask' })
    const executedSteps: string[] = []
    const runner: StepRunner = {
      async run(context) {
        executedSteps.push(context.step.id)
        const run = await harness.start({
          taskId: context.task.id,
          botId: context.task.botId,
          goal: context.todo.title,
          workspaceDir: context.task.workspaceDir,
          model: context.task.model,
          permissionLevel: context.task.permissionLevel,
        })
        context.useRun(run.runId)
        await context.callTool({ name: 'shell', input: { cmd: 'ls' } })
        return {}
      },
    }
    const h = await fixture({ harness, permission, stepRunner: runner, approvalKey: TEST_KEY })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, {
        todos: todos('inspect the workspace'),
      })

      const parked = await h.runtime.runTask(taskId)
      expect(parked.status).toBe('waiting_approval')
      expect(harness.effects).toBe(0)

      const [request] = await h.runtime.listApprovals(taskId)
      expect(request).toBeDefined()
      expect(request?.outcome).toBeUndefined()
      await h.runtime.approve(taskId, request!.requestId, 'approved')

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      // Two attempts of the same durable step: the resume kept the scope.
      expect(executedSteps).toHaveLength(2)
      expect(executedSteps[0]).toBe(executedSteps[1])
      expect(harness.effects).toBe(1)

      const history = await h.runtime.history(taskId)
      expect(history.filter((event) => event.type === 'approval.request')).toHaveLength(1)
      expect(history.filter((event) => event.type === 'approval.consumed')).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test('a rejected request fails the task and never completes the step', async () => {
    const runner: StepRunner = {
      async run() {
        throw new NeedsApprovalError('confirm deploy', {
          code: 'confirm',
          details: { toolCall: { name: 'deploy', input: { target: 'prod' } } },
        })
      },
    }
    const h = await fixture({ stepRunner: runner, approvalKey: TEST_KEY })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      expect((await h.runtime.runTask(taskId)).status).toBe('waiting_approval')

      const [request] = await h.runtime.listApprovals(taskId)
      expect(request).toBeDefined()
      await h.runtime.approve(taskId, request!.requestId, 'rejected', 'alice', 'not today')

      const failed = await h.runtime.getTask(taskId)
      expect(failed?.state).toBe('failed')
      expect(failed?.lastError?.code).toBe('approval_rejected')

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect(result.error?.code).toBe('approval_rejected')
      const steps = await h.runtime.listSteps(taskId)
      expect(steps.every((step) => step.state !== 'done')).toBe(true)
    } finally {
      await h.close()
    }
  })

  test('an expired request cannot be approved and fails the task closed', async () => {
    let clock = 1_700_000_000_000
    const runner: StepRunner = {
      async run() {
        throw new NeedsApprovalError('confirm shell', {
          code: 'confirm',
          details: { toolCall: { name: 'shell', input: { cmd: 'ls' } } },
        })
      },
    }
    const h = await fixture({
      stepRunner: runner,
      now: () => clock,
      approvalPolicy: { requestTtlMs: 60_000 },
    })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      expect((await h.runtime.runTask(taskId)).status).toBe('waiting_approval')
      const [request] = await h.runtime.listApprovals(taskId)
      expect(request).toBeDefined()

      clock += 61_000
      // Fail closed: a late "yes" is refused, not honoured.
      await expect(
        h.runtime.approve(taskId, request!.requestId, 'approved'),
      ).rejects.toMatchObject({ code: 'approval_expired' })
      expect((await h.runtime.getTask(taskId))?.state).toBe('waiting_approval')

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect(result.error?.code).toBe('approval_expired')

      const { store } = approvals(h.runtime, () => clock)
      expect(store.getToken(request!.requestId)).toBeNull()
    } finally {
      await h.close()
    }
  })

  test('the minted token names the run, step, tool and argument hash', async () => {
    const h = await fixture({ approvalKey: TEST_KEY })
    const clock = 1_700_000_000_000
    try {
      const { service, store } = approvals(h.runtime, () => clock)
      const created = await service.request(requestInput())
      const decision = await service.decide(created.id, 'approved', 'alice')
      const token = decision.token
      expect(token).toBeDefined()
      expect(token?.runId).toBe(SCOPE.runId)
      expect(token?.stepId).toBe(SCOPE.stepId)
      expect(token?.tool).toBe(SCOPE.tool)
      expect(token?.argsHash).toBe(SCOPE.argsHash)
      expect(token?.approver).toBe('alice')
      expect(verifyScopedToken(token!, SCOPE, TEST_KEY, clock)).toEqual({ ok: true })
      expect(store.getToken(created.id)).toEqual(token!)
    } finally {
      await h.close()
    }
  })

  test('a token can only be consumed once', async () => {
    const h = await fixture({ approvalKey: TEST_KEY })
    const clock = 1_700_000_000_000
    try {
      const { service, store } = approvals(h.runtime, () => clock)
      const created = await service.request(requestInput())
      await service.decide(created.id, 'approved', 'alice')

      const first = await store.consumeToken(created.id, SCOPE, TEST_KEY, clock)
      expect(first.ok).toBe(true)
      const second = await store.consumeToken(created.id, SCOPE, TEST_KEY, clock)
      expect(second).toEqual({ ok: false, reason: 'already_consumed' })
      expect(store.findUnconsumed('task-1', SCOPE.stepId, SCOPE.tool, SCOPE.argsHash)).toBeNull()
    } finally {
      await h.close()
    }
  })

  test('a token is rejected when the arguments differ', async () => {
    const h = await fixture({ approvalKey: TEST_KEY })
    const clock = 1_700_000_000_000
    try {
      const { service, store } = approvals(h.runtime, () => clock)
      const created = await service.request(requestInput())
      await service.decide(created.id, 'approved', 'alice')

      const otherArgs = hashToolArgs({ cmd: 'rm -rf /' })
      const wrong = await store.consumeToken(
        created.id,
        { ...SCOPE, argsHash: otherArgs },
        TEST_KEY,
        clock,
      )
      expect(wrong).toEqual({ ok: false, reason: 'mismatch' })

      // The mismatch did not burn the capability: the approved call still works.
      const right = await store.consumeToken(created.id, SCOPE, TEST_KEY, clock)
      expect(right.ok).toBe(true)
    } finally {
      await h.close()
    }
  })

  test('escalation keeps the request open and never approves it', async () => {
    let clock = 1_700_000_000_000
    const h = await fixture({ approvalKey: TEST_KEY })
    try {
      const { store } = approvals(h.runtime, () => clock)
      const service = new ApprovalService({
        store,
        db: approvalDatabase(h.runtime.database),
        now: () => clock,
        requestTtlMs: 10 * 60_000,
        sweeps: { reminderAfterMs: 1000, escalateAfterMs: 2000, maxEscalations: 2 },
      })
      const created = await service.request(requestInput({ ttlMs: 10 * 60_000 }))

      clock += 1000
      const reminded = await service.sweep()
      expect(reminded.reminders.map((item) => item.id)).toEqual([created.id])
      expect(reminded.escalations).toHaveLength(0)
      expect((await store.get(created.id))?.status).toBe('pending')

      clock += 2000
      const escalated = await service.sweep()
      expect(escalated.escalations.map((item) => item.id)).toEqual([created.id])
      const open = await store.get(created.id)
      expect(open?.status).toBe('escalated')
      expect(open?.escalationLevel).toBe(1)
      expect(store.getToken(created.id)).toBeNull()

      clock += 2000
      const again = await service.sweep()
      expect(again.escalations).toHaveLength(1)
      expect((await store.get(created.id))?.escalationLevel).toBe(2)
      // No sweep path may ever mint an approval token.
      expect(store.getToken(created.id)).toBeNull()
      expect(await store.list({ status: 'approved' })).toHaveLength(0)
    } finally {
      await h.close()
    }
  })

  test('the sweep expires a past-due request and fails the parked task', async () => {
    let clock = 1_700_000_000_000
    const runner: StepRunner = {
      async run() {
        throw new NeedsApprovalError('confirm shell', {
          code: 'confirm',
          details: { toolCall: { name: 'shell', input: { cmd: 'ls' } } },
        })
      },
    }
    const h = await fixture({
      stepRunner: runner,
      now: () => clock,
      approvalPolicy: { requestTtlMs: 60_000 },
    })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      expect((await h.runtime.runTask(taskId)).status).toBe('waiting_approval')
      const [request] = await h.runtime.listApprovals(taskId)
      expect(request).toBeDefined()

      expect((await h.runtime.sweepApprovals()).expired).toHaveLength(0)

      clock += 61_000
      const swept = await h.runtime.sweepApprovals()
      expect(swept.expired.map((item) => item.id)).toEqual([request!.requestId])

      const task = await h.runtime.getTask(taskId)
      expect(task?.state).toBe('failed')
      expect(task?.lastError?.code).toBe('approval_expired')

      const history = await h.runtime.history(taskId)
      expect(history.some((event) => event.type === 'approval.expired')).toBe(true)
      expect(history.some((event) => event.type === 'approval.resolved')).toBe(false)
      await expect(
        h.runtime.approve(taskId, request!.requestId, 'approved'),
      ).rejects.toMatchObject({ code: 'approval_expired' })
    } finally {
      await h.close()
    }
  })

  test('a restart resumes a task parked on approval eight hours earlier, exactly once', async () => {
    const dir = makeTempDir('h1bot-approval-restart-')
    const workspace = makeWorkspace(dir)
    let clock = 1_700_000_000_000
    const now = (): number => clock
    let attempts = 0
    const runner: StepRunner = {
      async run() {
        attempts += 1
        if (attempts === 1) {
          throw new NeedsApprovalError('confirm deploy', {
            code: 'confirm',
            details: { toolCall: { name: 'deploy', input: { target: 'prod' } } },
          })
        }
        return {}
      },
    }

    try {
      let taskId = ''
      const first = await openRuntime(dir, { now, stepRunner: runner })
      try {
        ;({ taskId } = await seedTask(first, workspace))
        const parked = await first.runTask(taskId)
        expect(parked.status).toBe('waiting_approval')
        expect((await first.listSteps(taskId))[0]?.state).toBe('paused')
      } finally {
        // No live promise/socket/thread: the process can exit here.
        await first.close()
      }

      clock += 8 * 60 * 60_000

      const second = await openRuntime(dir, { now, stepRunner: runner })
      try {
        // A fresh process reads the pause back from SQLite.
        expect((await second.runTask(taskId!)).status).toBe('waiting_approval')
        const [request] = await second.listApprovals(taskId!)
        expect(request).toBeDefined()
        expect(request?.outcome).toBeUndefined()

        await second.approve(taskId!, request!.requestId, 'approved')
        const resumed = await second.runTask(taskId!)
        expect(resumed.status).toBe('done')
        // The approval is settled and nothing is left waiting, so the relaunched
        // window cannot offer a dead card (S10 D2).
        expect(attempts).toBe(2)
        expect(
          (await second.listApprovals(taskId!)).filter((row) => row.outcome === undefined),
        ).toHaveLength(0)
        // Resuming continued the same step; it did not run the task twice.
        expect(await second.listSteps(taskId!)).toHaveLength(1)

        const history = await second.history(taskId!)
        expect(history.filter((event) => event.type === 'approval.request')).toHaveLength(1)
        expect(history.filter((event) => event.type === 'approval.resolved')).toHaveLength(1)
        // One fresh step, then the same step resumed after the approval: no
        // second todo was created and nothing ran twice (S10 D2).
        const starts = history.filter((event) => event.type === 'step.start')
        expect(starts).toHaveLength(2)
        expect(
          starts.filter((event) => (event.payload as { resumed?: boolean }).resumed === true),
        ).toHaveLength(1)
      } finally {
        await second.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('a second identical request is idempotent', async () => {
    const h = await fixture({ approvalKey: TEST_KEY })
    try {
      const { service, store } = approvals(h.runtime)
      const first = await service.request(requestInput())
      const second = await service.request(requestInput())
      expect(second.id).toBe(first.id)
      expect(await store.list({ taskId: 'task-1' })).toHaveLength(1)

      // A repeated decision is a no-op; a conflicting one is refused.
      const rejected = await service.decide(first.id, 'rejected', 'alice')
      const again = await service.decide(first.id, 'rejected', 'alice')
      expect(again.outcome).toBe(rejected.outcome)
      expect(again.decidedAt).toBe(rejected.decidedAt)
      await expect(service.decide(first.id, 'approved', 'alice')).rejects.toMatchObject({
        code: 'approval_already_decided',
      })
    } finally {
      await h.close()
    }
  })
})
