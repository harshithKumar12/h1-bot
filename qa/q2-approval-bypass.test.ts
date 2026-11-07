/**
 * Q2 — approval bypass attempts must fail.
 *
 * Mode R drives the real local server + durable runtime: a pending approval
 * cannot be skipped by starting/resuming/transitioning the task, forged ids are
 * refused, a decision cannot be replayed with the other outcome, a rejection
 * cannot be retried into approval, cancellation clears the request and one
 * task's approval never answers another task.
 *
 * Mode S drives the safety layer the executor uses: a consumed approval stays
 * consumed, an approval only matches its exact tool call/task/workspace, and
 * denied or expired grants never reach the effect.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { PermissionContext, ToolCall } from '../packages/contracts/src/index.js'
import type { RuntimeTask } from '../packages/runtime/src/index.js'
import {
  ApprovalGate,
  PermissionEngine,
  SafeExecutor,
  SafetyError,
} from '../packages/safety/src/index.js'
import { cleanupDir, makeClock, tempDir, waitFor } from './support/env.js'
import { ScriptedHarness, toolStepRunner } from './support/harnesses.js'
import { startQaServer, type QaServer } from './support/server.js'

interface ApprovalView {
  readonly requestId: string
  readonly outcome?: 'approved' | 'rejected'
  readonly toolCall: { readonly name: string; readonly input: unknown }
}

interface TaskDetail {
  readonly id: string
  readonly state: string
  readonly attempts: number
  readonly steps: readonly { readonly todoId?: string; readonly state: string }[]
  readonly approvals: readonly ApprovalView[]
}

const NETWORK_CALL: ToolCall = { name: 'network', input: { url: 'https://example.com/qa' } }

interface QaFixture {
  readonly qa: QaServer
  readonly harness: ScriptedHarness
  readonly botId: string
}

async function setupQa(): Promise<QaFixture> {
  const harness = new ScriptedHarness()
  const qa = await startQaServer({
    harness,
    stepRunner: toolStepRunner(harness, NETWORK_CALL, { idempotencyKey: 'net-1' }),
  })
  const bot = await qa.json<{ id: string }>('POST', '/api/bots', { name: 'Approval bot' })
  return { qa, harness, botId: bot.id }
}

/** Create one task for the network tool and wait until its approval is pending. */
async function createPendingTask(
  fixture: QaFixture,
  goal = 'needs approval',
): Promise<{ taskId: string; requestId: string }> {
  const task = await fixture.qa.json<TaskDetail>('POST', '/api/tasks', {
    botId: fixture.botId,
    goal,
    todos: [{ id: 't1', title: 'network call' }],
  })
  await fixture.qa.json('POST', `/api/tasks/${task.id}/start`)
  const detail = await waitFor(
    () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${task.id}`),
    (current) => current.state === 'waiting_approval',
  )
  const approval = detail.approvals.find((entry) => entry.outcome === undefined)
  if (approval === undefined) throw new Error('the task is waiting but has no pending approval')
  return { taskId: task.id, requestId: approval.requestId }
}

function pendingApprovalOf(detail: TaskDetail): ApprovalView {
  const approval = detail.approvals.find((entry) => entry.outcome === undefined)
  if (approval === undefined) throw new Error('no pending approval')
  return approval
}

describe('Q2 approval bypass — durable runtime over HTTP', () => {
  test(
    'a pending approval cannot be skipped by start, resume, transition or a forged id',
    async () => {
      const fixture = await setupQa()
      try {
        const { taskId, requestId } = await createPendingTask(fixture)

        // Every "get on with it" route must leave the task waiting.
        for (const [method, path, body] of [
          ['POST', `/api/tasks/${taskId}/start`, undefined],
          ['POST', `/api/tasks/${taskId}/resume`, undefined],
          ['POST', `/api/tasks/${taskId}/transition`, { to: 'running' }],
        ] as const) {
          const result = await fixture.qa.jsonResult<TaskDetail>(method, path, body)
          expect(result.status).toBe(200)
          expect(result.body.state).toBe('waiting_approval')
        }

        // Forcing the terminal state is an illegal transition.
        const forcedDone = await fixture.qa.jsonResult('POST', `/api/tasks/${taskId}/transition`, {
          to: 'done',
        })
        expect(forcedDone.status).toBe(400)
        expect((forcedDone.body as { error: { code: string } }).error.code).toBe(
          'illegal_task_transition',
        )

        // Forged request ids and invalid outcomes are refused.
        const forged = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/ap_forged`,
          { outcome: 'approved' },
        )
        expect(forged.status).toBe(400)
        expect((forged.body as { error: { code: string } }).error.code).toBe('unknown_approval')
        const bogusOutcome = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'yes please' },
        )
        expect(bogusOutcome.status).toBe(400)
        expect((bogusOutcome.body as { error: { code: string } }).error.code).toBe(
          'invalid_outcome',
        )

        const detail = await fixture.qa.json<TaskDetail>('GET', `/api/tasks/${taskId}`)
        expect(detail.state).toBe('waiting_approval')
        expect(pendingApprovalOf(detail).requestId).toBe(requestId)
        expect(fixture.harness.calls).toHaveLength(0)
      } finally {
        await fixture.qa.close()
      }
    },
    60_000,
  )

  test(
    'an approval is single-use: same-outcome replay is a no-op, the opposite outcome is refused',
    async () => {
      const fixture = await setupQa()
      try {
        const { taskId, requestId } = await createPendingTask(fixture)
        const approved = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'approved' },
        )
        expect(approved.status).toBe(200)

        const done = await waitFor(
          () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
          (current) => current.state === 'done',
        )
        expect(done.state).toBe('done')
        expect(fixture.harness.calls).toHaveLength(1)

        // Replaying the same decision does not run the tool again …
        const replay = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'approved' },
        )
        expect(replay.status).toBe(200)
        // … and flipping the decision afterwards is refused.
        const flipped = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'rejected' },
        )
        expect(flipped.status).toBe(400)
        expect((flipped.body as { error: { code: string } }).error.code).toBe(
          'approval_already_resolved',
        )

        // Starting a finished task cannot re-run its approved effect.
        const restarted = await fixture.qa.jsonResult<TaskDetail>(
          'POST',
          `/api/tasks/${taskId}/start`,
        )
        expect(restarted.status).toBe(200)
        expect(restarted.body.state).toBe('done')
        expect(fixture.harness.calls).toHaveLength(1)

        const events = await fixture.qa.json<
          readonly { type: string; payload: { outcome?: string } }[]
        >('GET', `/api/tasks/${taskId}/events`)
        expect(
          events.filter(
            (event) => event.type === 'approval.resolved' && event.payload.outcome === 'approved',
          ),
        ).toHaveLength(1)
      } finally {
        await fixture.qa.close()
      }
    },
    60_000,
  )

  test(
    'a rejected approval stays rejected: restarting the task cannot turn it into a run',
    async () => {
      const fixture = await setupQa()
      try {
        const { taskId, requestId } = await createPendingTask(fixture)
        const rejected = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'rejected' },
        )
        expect(rejected.status).toBe(200)

        const failed = await waitFor(
          () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
          (current) => current.state === 'failed',
        )
        expect(failed.approvals).toHaveLength(1)
        expect(failed.approvals[0]?.outcome).toBe('rejected')
        expect(fixture.harness.calls).toHaveLength(0)

        // A retry re-uses the same deterministic request id, which is already
        // rejected, so the run fails again without asking or executing.
        const restart = await fixture.qa.jsonResult('POST', `/api/tasks/${taskId}/start`)
        expect(restart.status).toBe(200)
        const afterRetry = await waitFor(
          () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${taskId}`),
          (current) => current.state === 'failed' && current.attempts >= 2,
        )
        expect(afterRetry.attempts).toBe(2)
        expect(afterRetry.approvals).toHaveLength(1)
        expect(afterRetry.approvals[0]?.outcome).toBe('rejected')
        expect(fixture.harness.calls).toHaveLength(0)
        expect(afterRetry.steps.length).toBeGreaterThanOrEqual(1)
        expect(afterRetry.steps.every((step) => step.state !== 'done')).toBe(true)

        const events = await fixture.qa.json<readonly { type: string }[]>(
          'GET',
          `/api/tasks/${taskId}/events`,
        )
        expect(events.filter((event) => event.type === 'approval.request')).toHaveLength(1)
      } finally {
        await fixture.qa.close()
      }
    },
    60_000,
  )

  test(
    'cancelling a waiting task rejects its approval and no later decision can run it',
    async () => {
      const fixture = await setupQa()
      try {
        const { taskId, requestId } = await createPendingTask(fixture)
        const cancelled = await fixture.qa.jsonResult<RuntimeTask>(
          'POST',
          `/api/tasks/${taskId}/cancel`,
        )
        expect(cancelled.status).toBe(200)
        expect(cancelled.body.state).toBe('cancelled')

        const detail = await fixture.qa.json<TaskDetail>('GET', `/api/tasks/${taskId}`)
        expect(detail.approvals).toHaveLength(1)
        expect(detail.approvals[0]?.outcome).toBe('rejected')

        const late = await fixture.qa.jsonResult(
          'POST',
          `/api/tasks/${taskId}/approvals/${requestId}`,
          { outcome: 'approved' },
        )
        expect(late.status).toBe(400)
        expect((late.body as { error: { code: string } }).error.code).toBe(
          'approval_already_resolved',
        )

        const restart = await fixture.qa.jsonResult<TaskDetail>(
          'POST',
          `/api/tasks/${taskId}/start`,
        )
        expect(restart.status).toBe(200)
        expect(restart.body.state).toBe('cancelled')
        expect(fixture.harness.calls).toHaveLength(0)
      } finally {
        await fixture.qa.close()
      }
    },
    60_000,
  )

  test('one task’s approval never answers another task', async () => {
    const fixture = await setupQa()
    try {
      const first = await createPendingTask(fixture, 'first approval')
      const second = await createPendingTask(fixture, 'second approval')

      const cross = await fixture.qa.jsonResult(
        'POST',
        `/api/tasks/${second.taskId}/approvals/${first.requestId}`,
        { outcome: 'approved' },
      )
      expect(cross.status).toBe(400)
      expect((cross.body as { error: { code: string } }).error.code).toBe('unknown_approval')

      const firstDetail = await fixture.qa.json<TaskDetail>(
        'GET',
        `/api/tasks/${first.taskId}`,
      )
      const secondDetail = await fixture.qa.json<TaskDetail>(
        'GET',
        `/api/tasks/${second.taskId}`,
      )
      expect(firstDetail.state).toBe('waiting_approval')
      expect(secondDetail.state).toBe('waiting_approval')
      expect(pendingApprovalOf(firstDetail).requestId).toBe(first.requestId)
      expect(pendingApprovalOf(secondDetail).requestId).toBe(second.requestId)
      expect(fixture.harness.calls).toHaveLength(0)

      // The legitimate decisions still work, one effect each.
      await fixture.qa.json('POST', `/api/tasks/${second.taskId}/approvals/${second.requestId}`, {
        outcome: 'approved',
      })
      await fixture.qa.json('POST', `/api/tasks/${first.taskId}/approvals/${first.requestId}`, {
        outcome: 'rejected',
      })
      const secondDone = await waitFor(
        () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${second.taskId}`),
        (current) => current.state === 'done',
      )
      const firstFailed = await waitFor(
        () => fixture.qa.json<TaskDetail>('GET', `/api/tasks/${first.taskId}`),
        (current) => current.state === 'failed',
      )
      expect(secondDone.state).toBe('done')
      expect(firstFailed.state).toBe('failed')
      expect(fixture.harness.calls).toHaveLength(1)
    } finally {
      await fixture.qa.close()
    }
  }, 60_000)
})

function permissionContext(dir: string, overrides: Partial<PermissionContext> = {}): PermissionContext {
  return {
    botId: 'bot_qa',
    taskId: 'task_qa',
    workspaceDir: dir,
    level: 'workspace_write',
    ...overrides,
  }
}

function asSafetyError(error: unknown): SafetyError {
  if (!(error instanceof SafetyError)) {
    throw new Error(`expected a SafetyError, got ${String(error)}`)
  }
  return error
}

describe('Q2 approval bypass — executor and permission engine', () => {
  test('an approval that has already been consumed cannot run the tool twice', async () => {
    const dir = tempDir('h1bot-qa-q2-exec-')
    try {
      writeFileSync(join(dir, 'a.txt'), 'qa')
      const engine = new PermissionEngine()
      const executor = new SafeExecutor({ engine })
      const context = permissionContext(dir)
      const call: ToolCall = { name: 'delete_file', input: { path: 'a.txt' } }

      const running = executor.execute(context, call)
      const pending = await waitFor(
        async () => engine.gate.listPending({ taskId: context.taskId }),
        (records) => records.length === 1,
      )
      const approvalId = pending[0]?.id
      if (approvalId === undefined) throw new Error('no approval request')
      engine.gate.decide(approvalId, 'approved')
      const first = await running
      expect(first.ok).toBe(true)
      expect(existsSync(join(dir, 'a.txt'))).toBe(false)

      const replay = await executor.execute(context, call, { approvalId }).then(
        () => null,
        (error: unknown) => error,
      )
      expect(asSafetyError(replay).safetyCode).toBe('approval_replayed')
    } finally {
      cleanupDir(dir)
    }
  })

  test('an approval only matches its exact tool input, task and bot', async () => {
    const dir = tempDir('h1bot-qa-q2-print-')
    try {
      writeFileSync(join(dir, 'a.txt'), 'qa')
      writeFileSync(join(dir, 'b.txt'), 'qa')
      const engine = new PermissionEngine()
      const executor = new SafeExecutor({ engine })
      const context = permissionContext(dir)
      const callA: ToolCall = { name: 'delete_file', input: { path: 'a.txt' } }

      const request = engine.gate.request(context, callA, 'delete a.txt')
      const pending = await waitFor(
        async () => engine.gate.listPending({ taskId: context.taskId }),
        (records) => records.length === 1,
      )
      const approvalId = pending[0]?.id
      if (approvalId === undefined) throw new Error('no approval request')
      engine.gate.decide(approvalId, 'approved')
      await request

      const differentInput = await executor
        .execute(context, { name: 'delete_file', input: { path: 'b.txt' } }, { approvalId })
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(asSafetyError(differentInput).safetyCode).toBe('approval_fingerprint_mismatch')
      expect(existsSync(join(dir, 'b.txt'))).toBe(true)
      expect(existsSync(join(dir, 'a.txt'))).toBe(true)

      const differentTask = await executor
        .execute(permissionContext(dir, { taskId: 'task_other' }), callA, { approvalId })
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(asSafetyError(differentTask).safetyCode).toBe('approval_fingerprint_mismatch')
      expect(existsSync(join(dir, 'a.txt'))).toBe(true)
    } finally {
      cleanupDir(dir)
    }
  })

  test('a permission grant is single-use and expires', async () => {
    const dir = tempDir('h1bot-qa-q2-grant-')
    try {
      const clock = makeClock(1_000_000)
      const engine = new PermissionEngine({ now: clock.now })
      const call: ToolCall = { name: 'write_file', input: { path: 'c.txt', content: 'qa' } }
      const grant = await engine.authorize(permissionContext(dir), call)
      engine.consumeGrant(grant)
      expect(() => engine.consumeGrant(grant)).toThrow(/already used/)

      const expiring = new PermissionEngine({ now: clock.now, grantTtlMs: 1_000 })
      const shortGrant = await expiring.authorize(permissionContext(dir), call)
      clock.advance(5_000)
      const expired = (() => {
        try {
          expiring.consumeGrant(shortGrant)
          return null
        } catch (error) {
          return error
        }
      })()
      expect(asSafetyError(expired).safetyCode).toBe('approval_expired')
    } finally {
      cleanupDir(dir)
    }
  })

  test('an approval expires before it can be used', async () => {
    const dir = tempDir('h1bot-qa-q2-expiry-')
    try {
      const clock = makeClock(1_000_000)
      const engine = new PermissionEngine({ now: clock.now })
      const context = permissionContext(dir)
      const call: ToolCall = { name: 'delete_file', input: { path: 'a.txt' } }

      const request = engine.gate.request(context, call, 'delete a.txt', { timeoutMs: 1_000 })
      const pending = await waitFor(
        async () => engine.gate.listPending({ taskId: context.taskId }),
        (records) => records.length === 1,
      )
      const record = pending[0]
      if (record === undefined) throw new Error('no approval request')
      clock.advance(2_000)
      const decideError = (() => {
        try {
          engine.gate.decide(record.id, 'approved')
          return null
        } catch (error) {
          return error
        }
      })()
      expect(asSafetyError(decideError).safetyCode).toBe('approval_expired')
      const outcome = await request
      expect(outcome.outcome).toBe('rejected')

      // An approval granted earlier is worthless once its window has passed.
      const granted = engine.gate.request(context, call, 'delete a.txt')
      const [approvedRecord] = await waitFor(
        async () => engine.gate.listPending({ taskId: context.taskId }),
        (records) => records.length === 1,
      )
      if (approvedRecord === undefined) throw new Error('no approval request')
      engine.gate.decide(approvedRecord.id, 'approved')
      await granted
      clock.advance(10 * 60_000)
      const late = await engine.authorize(context, call, { approvalId: approvedRecord.id }).then(
        () => null,
        (error: unknown) => error,
      )
      expect(asSafetyError(late).safetyCode).toBe('approval_expired')
    } finally {
      cleanupDir(dir)
    }
  })

  test('denied tools and workspace escapes never reach the filesystem', async () => {
    const dir = tempDir('h1bot-qa-q2-deny-')
    try {
      const engine = new PermissionEngine()
      const executor = new SafeExecutor({ engine })

      const readOnly = await engine
        .authorize(permissionContext(dir, { level: 'read_only' }), {
          name: 'write_file',
          input: { path: 'blocked.txt', content: 'qa' },
        })
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(asSafetyError(readOnly).safetyCode).toBe('permission_denied')

      const escape = await executor
        .execute(permissionContext(dir), {
          name: 'write_file',
          input: { path: '../escape.txt', content: 'qa' },
        })
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(asSafetyError(escape).safetyCode).toBe('permission_denied')
      expect(existsSync(resolve(dir, '..', 'escape.txt'))).toBe(false)
      expect(existsSync(join(dir, 'blocked.txt'))).toBe(false)

      const unknown = await engine
        .authorize(permissionContext(dir), { name: 'rm_rf', input: {} })
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(asSafetyError(unknown).safetyCode).toBe('permission_denied')
    } finally {
      cleanupDir(dir)
    }
  })

  test('the approval gate refuses a replayed decision at its own seam', () => {
    const dir = tempDir('h1bot-qa-q2-gate-')
    try {
      const gate = new ApprovalGate()
      const context = permissionContext(dir)
      const call: ToolCall = { name: 'network', input: { url: 'https://example.com' } }
      const record = gate.create(context, call, 'network egress', { mandatory: true })
      gate.decide(record.id, 'approved')
      const replay = (() => {
        try {
          gate.decide(record.id, 'approved')
          return null
        } catch (error) {
          return error
        }
      })()
      expect(asSafetyError(replay).safetyCode).toBe('approval_not_pending')
      gate.consume(record.id, context, call)
      const consumeAgain = (() => {
        try {
          gate.consume(record.id, context, call)
          return null
        } catch (error) {
          return error
        }
      })()
      expect(asSafetyError(consumeAgain).safetyCode).toBe('approval_replayed')
    } finally {
      cleanupDir(dir)
    }
  })
})
