import { describe, expect, test } from 'bun:test'
import {
  InMemoryHarness,
  InMemoryPolicy,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type ToolCallRequest,
  type ToolCallResult,
} from '@h1bot/contracts'
import { DelegationService } from '../../automation/src/delegation.js'
import type { DelegationPolicySource } from '../src/index.js'
import { fixture, TEST_MODEL, type Fixture } from './helpers.js'

class CountingHarness implements HarnessPort {
  calls = 0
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
    this.calls += 1
    return this.inner.callTool(request)
  }

  stop(runId: string): Promise<void> {
    return this.inner.stop(runId)
  }

  isRunning(runId: string): boolean {
    return this.inner.isRunning(runId)
  }
}

/**
 * HX13 on the real path: the runtime reads the child's narrowing from
 * `DelegationService.policyFor` (structural, no dependency) and refuses
 * anything the parent did not grant.
 */
async function setup(
  options: {
    allowedTools?: readonly string[]
    maxRiskTier?: 'tier1' | 'tier2' | 'tier3'
    verdicts?: (policy: InMemoryPolicy) => void
  } = {},
) {
  const harness = new CountingHarness()
  const policy = new InMemoryPolicy({ now: () => 1_000 })
  options.verdicts?.(policy)
  // The runtime reads narrowing from the service, and the service creates its
  // children through the runtime: bind it after opening, before any delegate().
  let runtime: Fixture['runtime'] | undefined
  const service = new DelegationService({
    taskFactory: {
      async createChildTask(request) {
        const task = await runtime!.createTask({
          botId: request.botId,
          goal: request.goal,
          workspaceDir: request.workspaceDir!,
          permissionLevel: 'workspace_write',
          model: TEST_MODEL,
        })
        return { taskId: task.id }
      },
      async childStatus() {
        return 'done' as const
      },
    },
    parentScope: {
      scopeOf() {
        return { allowedTools: ['read_file', 'send_email'], maxRiskTier: 'tier3', approvalOwner: 'parent-human' }
      },
    },
  })
  const f = await fixture({ harness, policy, delegation: service })
  runtime = f.runtime
  const bot = await f.runtime.createBot({ name: 'Delegating bot', model: TEST_MODEL })
  const parent = await f.runtime.createTask({
    botId: bot.id,
    goal: 'parent task',
    workspaceDir: f.workspace,
    permissionLevel: 'workspace_write',
    model: TEST_MODEL,
  })
  const child = await service.delegate({
    parentTaskId: parent.id,
    botId: bot.id,
    goal: 'child task',
    workspaceDir: f.workspace,
    allowedTools: options.allowedTools ?? ['read_file'],
    maxRiskTier: options.maxRiskTier ?? 'tier1',
  })
  const run = await harness.start({
    taskId: child.taskId,
    botId: bot.id,
    goal: 'child task',
    workspaceDir: f.workspace,
    model: TEST_MODEL,
    permissionLevel: 'workspace_write',
  })
  return { f, harness, policy, service, bot, parent, child, run }
}

describe('delegated child authority (HX13)', () => {
  test('a child runs an allow-listed tool and a full task still runs everything', async () => {
    const { f, harness, policy, service, bot, child, run } = await setup()
    try {
      // The source the runtime reads is the service itself.
      const source: DelegationPolicySource = service
      expect(source.policyFor(child.taskId)?.maxRiskTier).toBe('tier1')

      const result = await f.runtime.invokeTool(
        child.taskId,
        { name: 'read_file', input: { path: 'a.txt' } },
        { runId: run.runId, idempotencyKey: 'child-read' },
      )
      expect(result.ok).toBe(true)
      expect(harness.calls).toBe(1)
      expect(policy.decisions()).toHaveLength(1)

      // A task with no delegation entry is untouched.
      const plain = await f.runtime.createTask({
        botId: bot.id,
        goal: 'plain',
        workspaceDir: f.workspace,
        permissionLevel: 'workspace_write',
        model: TEST_MODEL,
      })
      const plainRun = await harness.start({
        taskId: plain.id,
        botId: bot.id,
        goal: 'plain',
        workspaceDir: f.workspace,
        model: TEST_MODEL,
        permissionLevel: 'workspace_write',
      })
      expect(service.policyFor(plain.id)).toBeUndefined()
      await f.runtime.invokeTool(
        plain.id,
        { name: 'write_file', input: { path: 'b.txt', text: 'hi' } },
        { runId: plainRun.runId, idempotencyKey: 'plain-write' },
      )
      expect(harness.calls).toBe(2)
    } finally {
      await f.close()
    }
  })

  test('a tool outside the allow-list is refused before policy and never reaches the harness', async () => {
    const { f, harness, policy, child, run } = await setup({ allowedTools: ['read_file'] })
    try {
      const error = await f.runtime
        .invokeTool(
          child.taskId,
          { name: 'write_file', input: { path: 'a.txt', text: 'x' } },
          { runId: run.runId, idempotencyKey: 'child-write' },
        )
        .catch((caught: unknown) => caught as { code?: string })

      expect(error).toMatchObject({ code: 'delegation_tool_denied' })
      expect(harness.calls).toBe(0)
      expect(policy.decisions()).toHaveLength(0)
      const events = await f.runtime.history(child.taskId)
      const denied = events.find((event) => event.type === 'delegation.denied')
      expect(denied?.payload).toMatchObject({
        tool: 'write_file',
        reason: 'tool_not_delegated',
        allowedTools: ['read_file'],
      })
    } finally {
      await f.close()
    }
  })

  test('a verdict above the delegated tier is refused, not turned into an approval', async () => {
    const { f, child, run } = await setup({
      allowedTools: ['read_file', 'send_email'],
      maxRiskTier: 'tier1',
      verdicts: (policy) =>
        policy.setVerdict('send_email', {
          decision: 'ask',
          tier: 'tier2',
          request: {
            tier: 'tier2',
            tool: 'send_email',
            argsHash: 'mock',
            riskSummary: 'Send a customer message',
            proposedOutcome: 'Send the message',
            reason: 'Customer messages ask by default',
            mandatory: false,
            category: 'messaging',
          },
        }),
    })
    try {
      const error = await f.runtime
        .invokeTool(
          child.taskId,
          { name: 'send_email', input: { to: 'customer@example.com', text: 'hello' } },
          { runId: run.runId, idempotencyKey: 'child-email' },
        )
        .catch((caught: unknown) => caught as { code?: string })

      expect(error).toMatchObject({ code: 'delegation_tier_denied' })
      expect(await f.runtime.listApprovals(child.taskId)).toHaveLength(0)
      const events = await f.runtime.history(child.taskId)
      expect(events.find((event) => event.type === 'delegation.denied')?.payload).toMatchObject({
        tool: 'send_email',
        reason: 'tier_not_delegated',
        tier: 'tier2',
        maxRiskTier: 'tier1',
      })
    } finally {
      await f.close()
    }
  })
})
