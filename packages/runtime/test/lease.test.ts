import { hostname } from 'node:os'
import { describe, expect, test } from 'bun:test'
import type { StepRunner } from '../src/index.js'
import { fixture, openRuntime, seedTask, waitFor } from './helpers.js'

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      },
      { once: true },
    )
  })
}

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
      const { taskId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.transition(taskId, 'running')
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
    const aRunner: StepRunner = {
      async run(_context, signal) {
        aRunnerCalls += 1
        await delay(250, signal)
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
      await new Promise((resolve) => setTimeout(resolve, 140))
      expect(b.acquireLease(taskId)).toBe(true)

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
