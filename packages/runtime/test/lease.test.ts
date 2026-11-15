import { hostname } from 'node:os'
import { describe, expect, test } from 'bun:test'
import {
  ApprovalService,
  DurableApprovalStore,
  approvalDatabase,
  type StepRunner,
} from '../src/index.js'
import { fixture, openRuntime, seedTask, waitFor } from './helpers.js'

describe('R12 lease ownership', () => {
  test('only one owner holds a live lease; expiry allows takeover', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      expect(h.runtime.acquireLease(taskId, { owner: 'owner-a', ttlMs: 30 })).toBe(true)
      expect(h.runtime.acquireLease(taskId, { owner: 'owner-b', ttlMs: 1_000 })).toBe(false)
      expect(h.runtime.renewLease(taskId)).toBe(false) // this runtime is not the owner

      const lease = h.runtime.getLease(taskId)
      expect(lease?.owner).toBe('owner-a')

      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(h.runtime.acquireLease(taskId, { owner: 'owner-b', ttlMs: 10 })).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(h.runtime.acquireLease(taskId, { owner: 'owner-c', ttlMs: 1_000 })).toBe(true)
    } finally {
      await h.close()
    }
  })

  test('a stale lease from a dead local process is recovered', async () => {
    const h = await fixture({
      stepRunner: {
        async run() {
          return {}
        },
      },
    })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      const deadOwner = `${hostname()}:999999:dead`
      expect(h.runtime.acquireLease(taskId, { owner: deadOwner, ttlMs: 60_000 })).toBe(true)

      const recovery = await h.runtime.recoverInterrupted()
      expect(recovery.reclaimed).toContain(taskId)
      expect(recovery.resumable).toContain(taskId)
      expect(h.runtime.getLease(taskId)).toBeNull()

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
    } finally {
      await h.close()
    }
  })

  test('waiting_approval tasks are reported but not auto-resumed', async () => {
    const h = await fixture()
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
      // A real pause is backed by a durable request; without one the recovery
      // sweep correctly treats the wait as stale (S10 D2).
      const db = approvalDatabase(h.runtime.database)
      const store = new DurableApprovalStore({ db, signingKey: 'lease-test-signing-key' })
      const service = new ApprovalService({ store, db })
      const request = await service.request({
        taskId,
        botId,
        runId: `${taskId}:1`,
        stepId: 'step-1',
        tool: 'shell',
        args: { cmd: 'ls' },
        argsHash: 'lease-args-hash',
        tier: 'tier2',
        riskSummary: 'reads the workspace',
        proposedOutcome: 'Run shell with ls',
        reason: 'needs a human',
      })
      service.pause(taskId, request.id, 'needs a human')
      await h.runtime.transition(taskId, 'waiting_approval')
      const recovery = await h.runtime.recoverInterrupted()
      expect(recovery.waitingApproval).toContain(taskId)
      expect(recovery.resumable).not.toContain(taskId)
    } finally {
      await h.close()
    }
  })

  test('a runtime that loses its lease stops before finishing the task', async () => {
    let aRunnerCalls = 0
    // The step is held open by the test instead of by a timer. A fixed sleep
    // before the takeover raced the step: under load the sleep could outlive
    // the 250 ms step, so A reached `done` before B ever took the lease. With
    // a barrier the ordering is guaranteed: A cannot finish until B owns the
    // lease.
    let releaseStep!: () => void
    const stepHeld = new Promise<void>((resolve) => {
      releaseStep = resolve
    })
    const aRunner: StepRunner = {
      async run(_context, signal) {
        aRunnerCalls += 1
        await stepHeld
        if (signal.aborted) throw new Error('aborted')
        return {}
      },
    }
    const h = await fixture({
      stepRunner: aRunner,
      leaseTtlMs: 80,
      heartbeatIntervalMs: 10_000,
    })
    const b = await openRuntime(h.dir, {
      ownerId: 'B',
      stepRunner: {
        async run() {
          return {}
        },
      },
    })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const running = h.runtime.runTask(taskId)
      await waitFor(() => aRunnerCalls === 1)
      // A holds a lease with an 80 ms TTL and a 10 s heartbeat, so waiting past
      // the TTL expires it. A is blocked inside the step the whole time.
      await new Promise((resolve) => setTimeout(resolve, 140))
      expect(b.acquireLease(taskId)).toBe(true)

      releaseStep()
      const lost = await running
      expect(lost.status).toBe('lease_lost')
      expect((await h.runtime.getTask(taskId))?.lease?.owner).toBe('B')

      const finished = await b.runTask(taskId)
      expect(finished.status).toBe('done')
      expect((await b.getTask(taskId))?.state).toBe('done')
    } finally {
      await b.close()
      await h.close()
    }
  })
})
