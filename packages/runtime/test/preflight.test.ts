import { describe, expect, test } from 'bun:test'
import {
  hashToolArgs,
  InMemoryHarness,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type ModelRef,
  type PolicyContext,
  type PolicyPlanStep,
  type PolicyVerdict,
  type ToolCall,
  type ToolCallRequest,
  type ToolCallResult,
} from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import {
  cleanupDir,
  fixture,
  makeTempDir,
  makeWorkspace,
  openRuntime,
  seedTask,
  TEST_MODEL,
  todos,
} from './helpers.js'

const CALL: ToolCall = { name: 'send_email', input: { to: 'customer@example.com', text: 'hello' } }
const ARGS_HASH = hashToolArgs(CALL.input)

/** A policy that asks for one tool and allows everything else. */
class AskingPolicy {
  dryRuns = 0
  private readonly asks: number

  constructor(options: { tool?: string; tier?: 'tier2' | 'tier3'; asks?: number } = {}) {
    this.tool = options.tool ?? CALL.name
    this.tier = options.tier ?? 'tier2'
    this.asks = options.asks ?? 1
  }

  readonly tool: string
  readonly tier: 'tier2' | 'tier3'

  async evaluate(call: ToolCall, _ctx: PolicyContext): Promise<PolicyVerdict> {
    if (call.name !== this.tool) {
      return { decision: 'allow', tier: 'tier0', reason: 'read-only call', autoApproved: true }
    }
    return {
      decision: 'ask',
      tier: this.tier,
      request: {
        tier: this.tier,
        tool: call.name,
        argsHash: hashToolArgs(call.input),
        riskSummary: 'Send a customer message',
        proposedOutcome: 'Send the message',
        reason: 'Customer messages ask by default',
        mandatory: this.tier === 'tier3',
        category: 'messaging',
      },
    }
  }

  async dryRun(_plan: readonly PolicyPlanStep[], _ctx: PolicyContext): Promise<readonly never[]> {
    this.dryRuns += 1
    const ask = {
      tier: this.tier,
      tool: this.tool,
      argsHash: ARGS_HASH,
      riskSummary: 'Send a customer message',
      proposedOutcome: 'Send the message',
      reason: 'Customer messages ask by default',
      mandatory: this.tier === 'tier3',
      category: 'messaging',
    }
    return Array.from({ length: this.asks }, () => ask) as never
  }

  decisions(): readonly never[] {
    return []
  }
}

class CountingHarness implements HarnessPort {
  effects = 0
  private readonly inner = new InMemoryHarness()

  start(options: HarnessStartOptions): Promise<HarnessRun> {
    return this.inner.start(options)
  }

  stream(runId: string, handler: (event: EventEnvelope) => void, signal?: AbortSignal): Promise<void> {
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

/** A step that starts a run and makes the one call the plan asks about. */
function sendingRunner(harness: CountingHarness, model: ModelRef = TEST_MODEL): StepRunner {
  return {
    async run(context) {
      const run = await harness.start({
        taskId: context.task.id,
        botId: context.task.botId,
        goal: context.todo.title,
        workspaceDir: context.task.workspaceDir,
        model,
        permissionLevel: context.task.permissionLevel,
      })
      context.useRun(run.runId)
      await context.callTool(CALL)
      return {}
    },
  }
}

const quietRunner: StepRunner = {
  async run() {
    return {}
  },
}

describe('pre-flight approval bundle at task start (HX4)', () => {
  test('the plan is dry-run once and stored as a bundle without blocking the steps', async () => {
    const policy = new AskingPolicy()
    const ran: string[] = []
    const runner: StepRunner = {
      async run(context) {
        ran.push(context.todo.title)
        return {}
      },
    }
    const f = await fixture({ policy, stepRunner: runner })
    try {
      const { taskId } = await seedTask(f.runtime, f.workspace, {
        todos: [{ title: 'Email the customer', tools: [CALL.name] }, { title: 'Wrap up' }],
      })

      const result = await f.runtime.runTask(taskId)
      // The ask is open the whole time and both steps still run: a pre-flight
      // bundle is a read of the plan, not a gate on the work.
      expect(result.status).toBe('done')
      expect(ran).toEqual(['Email the customer', 'Wrap up'])
      expect((await f.runtime.getTask(taskId))?.todos.every((todo) => todo.status === 'done')).toBe(true)
      expect(policy.dryRuns).toBe(1)

      const rows = await f.runtime.listApprovals(taskId)
      expect(rows).toHaveLength(1)
      // The task finished without adopting the pre-flight row, so it is
      // superseded: the runtime settles it rather than leaving "Approval
      // needed" on a done task (S10 D2).
      expect(rows[0]?.outcome).toBe('rejected')

      const events = await f.runtime.history(taskId)
      const types = events.map((event) => event.type)
      expect(types).toContain('preflight.planned')
      expect(types).toContain('approval.bundle')
      expect(types).toContain('approval.expired')
      // One bundle, printed once, and no per-step request was raised.
      expect(types.filter((type) => type === 'approval.bundle')).toHaveLength(1)
      expect(types.filter((type) => type === 'approval.request')).toHaveLength(0)
      const bundle = events.find((event) => event.type === 'approval.bundle')?.payload as {
        bundleId?: string
        count: number
      }
      expect(bundle.bundleId).toBeDefined()
      expect(bundle.count).toBe(1)

      // A second run of a done task is a no-op: the dry run does not repeat.
      await f.runtime.runTask(taskId)
      expect(policy.dryRuns).toBe(1)
    } finally {
      await f.close()
    }
  })

  test('a step adopts the pre-flight row, so the human is asked once', async () => {
    const harness = new CountingHarness()
    const policy = new AskingPolicy()
    const f = await fixture({
      harness,
      policy,
      stepRunner: sendingRunner(harness),
      approvalKey: 'test-approval-key-0123456789',
    })
    try {
      const { taskId } = await seedTask(f.runtime, f.workspace, {
        todos: [{ title: 'Email the customer', tools: [CALL.name] }],
      })

      const parked = await f.runtime.runTask(taskId)
      expect(parked.status).toBe('waiting_approval')
      expect(harness.effects).toBe(0)

      const rows = await f.runtime.listApprovals(taskId)
      expect(rows).toHaveLength(1)
      const [row] = rows
      expect(row?.outcome).toBeUndefined()

      const events = await f.runtime.history(taskId)
      const types = events.map((event) => event.type)
      expect(types.filter((type) => type === 'approval.bundle')).toHaveLength(1)
      expect(types).toContain('approval.adopted')
      const adopted = events.find((event) => event.type === 'approval.adopted')?.payload as {
        requestId: string
        bundleId?: string
        stepId: string
      }
      expect(adopted.requestId).toBe(row!.requestId)
      expect(adopted.bundleId).toBeDefined()
      expect(adopted.stepId.length).toBeGreaterThan(0)
      // The step announces the request it adopted — the same one, not a second.
      const announced = events.find((event) => event.type === 'approval.request')?.payload as {
        requestId?: string
      }
      expect(announced.requestId).toBe(row!.requestId)

      await f.runtime.approve(taskId, row!.requestId, 'approved')
      const done = await f.runtime.runTask(taskId)
      expect(done.status).toBe('done')
      expect(harness.effects).toBe(1)
    } finally {
      await f.close()
    }
  })

  test('a restart does not dry-run or bundle the plan again', async () => {
    const dir = makeTempDir()
    const workspace = makeWorkspace(dir)
    const policy = new AskingPolicy()
    const firstHarness = new CountingHarness()
    const first = await openRuntime(dir, {
      policy,
      harness: firstHarness,
      stepRunner: sendingRunner(firstHarness),
      approvalKey: 'test-approval-key-0123456789',
    })
    let taskId: string
    try {
      const seeded = await seedTask(first, workspace, {
        todos: [{ title: 'Email the customer', tools: [CALL.name] }],
      })
      taskId = seeded.taskId
      expect((await first.runTask(taskId)).status).toBe('waiting_approval')
      expect(policy.dryRuns).toBe(1)
    } finally {
      await first.close()
    }

    const second = await openRuntime(dir, {
      policy,
      harness: new CountingHarness(),
      stepRunner: quietRunner,
      approvalKey: 'test-approval-key-0123456789',
    })
    try {
      // Resuming re-parks on the same pending request and never asks twice.
      expect((await second.runTask(taskId! as never)).status).toBe('waiting_approval')
      expect(policy.dryRuns).toBe(1)
      expect(await second.listApprovals(taskId! as never)).toHaveLength(1)
      const types = (await second.history(taskId! as never)).map((event) => event.type)
      expect(types.filter((type) => type === 'approval.bundle')).toHaveLength(1)
    } finally {
      await second.close()
      cleanupDir(dir)
    }
  })
})
