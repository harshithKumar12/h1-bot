import { describe, expect, test } from 'bun:test'
import {
  FatalError,
  InMemoryHarness,
  InMemoryPermission,
  InMemorySecrets,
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
import { fixture, seedTask, TEST_MODEL } from './helpers.js'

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

async function startRun(harness: CountingHarness, taskId: string, botId: string, workspace: string) {
  return harness.start({
    taskId,
    botId,
    goal: 'tool test',
    workspaceDir: workspace,
    model: TEST_MODEL,
    permissionLevel: 'workspace_write',
  })
}

describe('R8 idempotency keys for tool side effects', () => {
  test('a replayed tool call returns the cached result without calling the harness again', async () => {
    const harness = new CountingHarness()
    const permission = new InMemoryPermission()
    const h = await fixture({ harness, permission })
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      const run = await startRun(harness, taskId, botId, h.workspace)

      const call = { name: 'write_file', input: { path: 'a.txt', text: 'hello' } }
      const first = await h.runtime.invokeTool(taskId, call, {
        idempotencyKey: 'effect-1',
        runId: run.runId,
      })
      const second = await h.runtime.invokeTool(taskId, call, {
        idempotencyKey: 'effect-1',
        runId: run.runId,
      })
      expect(second).toEqual(first)
      expect(harness.calls).toBe(1)
      const results = (await h.runtime.history(taskId)).filter((event) => event.type === 'tool.result')
      expect(results.some((event) => (event.payload as { cached?: boolean }).cached === true)).toBe(true)
    } finally {
      await h.close()
    }
  })

  test('a denied tool call never reaches the harness', async () => {
    const harness = new CountingHarness()
    const permission = new InMemoryPermission({ policy: () => 'deny' })
    const h = await fixture({ harness, permission })
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      const run = await startRun(harness, taskId, botId, h.workspace)
      const denied = h.runtime.invokeTool(
        taskId,
        { name: 'shell', input: { cmd: 'rm -rf /' } },
        { idempotencyKey: 'denied-1', runId: run.runId },
      )
      await expect(denied).rejects.toBeInstanceOf(FatalError)
      await expect(denied).rejects.toMatchObject({ code: 'tool_denied' })
      expect(harness.calls).toBe(0)
    } finally {
      await h.close()
    }
  })
})

describe('R9 approval gate for tool calls', () => {
  test('an ask decision parks the call and runs it only after approval', async () => {
    const harness = new CountingHarness()
    const permission = new InMemoryPermission({ policy: () => 'ask' })
    const h = await fixture({ harness, permission })
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      const run = await startRun(harness, taskId, botId, h.workspace)
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))
      const call = { name: 'shell', input: { cmd: 'ls' } }

      // HX1: the call returns as NeedsApprovalError instead of waiting.
      await expect(
        h.runtime.invokeTool(taskId, call, { idempotencyKey: 'ask-1', runId: run.runId }),
      ).rejects.toMatchObject({ code: 'needs_approval' })
      expect((await h.runtime.getTask(taskId))?.state).toBe('waiting_approval')
      expect(harness.calls).toBe(0)

      const request = (await h.runtime.history(taskId)).find(
        (event) => event.type === 'approval.request',
      )
      expect(request).toBeDefined()
      const requestId = (request!.payload as { requestId: string }).requestId
      await h.runtime.approve(taskId, requestId, 'approved')

      // The human decision plus a re-invocation executes it, once.
      const result = await h.runtime.invokeTool(taskId, call, {
        idempotencyKey: 'ask-1',
        runId: run.runId,
      })
      expect(result.ok).toBe(true)
      expect((await h.runtime.getTask(taskId))?.state).toBe('running')
      expect(harness.calls).toBe(1)
      expect(events).toContain('approval.consumed')
      const states = (await h.runtime.history(taskId))
        .filter((event) => event.type === 'task.state')
        .map((event) => (event.payload as { to: string }).to)
      expect(states).toContain('waiting_approval')
    } finally {
      await h.close()
    }
  })

  test('a rejected ask fails the task and never runs the tool', async () => {
    const harness = new CountingHarness()
    const permission = new InMemoryPermission({ policy: () => 'ask' })
    const h = await fixture({ harness, permission })
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      const run = await startRun(harness, taskId, botId, h.workspace)
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))
      const call = { name: 'shell', input: { cmd: 'ls' } }

      await expect(
        h.runtime.invokeTool(taskId, call, { idempotencyKey: 'ask-2', runId: run.runId }),
      ).rejects.toMatchObject({ code: 'needs_approval' })
      const request = (await h.runtime.history(taskId)).find(
        (event) => event.type === 'approval.request',
      )
      expect(request).toBeDefined()
      const requestId = (request!.payload as { requestId: string }).requestId
      await h.runtime.approve(taskId, requestId, 'rejected')

      const task = await h.runtime.getTask(taskId)
      expect(task?.state).toBe('failed')
      expect(task?.lastError?.code).toBe('approval_rejected')

      // A later attempt with the same key is refused, not executed.
      await expect(
        h.runtime.invokeTool(taskId, call, { idempotencyKey: 'ask-2', runId: run.runId }),
      ).rejects.toMatchObject({ code: 'approval_rejected' })
      expect(harness.calls).toBe(0)
      expect(events).toContain('approval.resolved')
    } finally {
      await h.close()
    }
  })
})

describe('secret hygiene', () => {
  test('known secret values are redacted from events and stored errors', async () => {
    const token = 'sk-live-supersecret-1234567890'
    const secrets = new InMemorySecrets()
    await secrets.set('model.deepseek.apiKey', token)
    const runner: StepRunner = {
      async run() {
        throw new FatalError(`provider rejected key ${token}`, { code: 'key_rejected' })
      },
    }
    const h = await fixture({ secrets, stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.publish(taskId, 'agent.message', { text: `using ${token}` })
      await h.runtime.runTask(taskId)
      const history = await h.runtime.history(taskId)
      expect(JSON.stringify(history)).not.toContain(token)
      expect(JSON.stringify(await h.runtime.listSteps(taskId))).not.toContain(token)
      expect((await h.runtime.getTask(taskId))?.lastError?.message).not.toContain(token)
    } finally {
      await h.close()
    }
  })

  test('uses the shared S6 redactor, so credential shapes are caught without registration', async () => {
    // Nothing is stored in the secret store here: this is pattern redaction,
    // which the deleted S4-only redactor did not implement.
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.publish(taskId, 'agent.message', {
        text: 'request failed with Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
        body: '{"apiKey":"plaintext-value-that-must-never-be-stored"}',
      })
      const history = await h.runtime.history(taskId)
      const serialised = JSON.stringify(history)
      expect(serialised).not.toContain('abcdefghijklmnopqrstuvwxyz012345')
      expect(serialised).not.toContain('plaintext-value-that-must-never-be-stored')
      expect(serialised).toContain('[redacted]')
    } finally {
      await h.close()
    }
  })
})
