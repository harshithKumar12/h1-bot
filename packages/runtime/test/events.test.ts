import { describe, expect, test } from 'bun:test'
import { FatalError, InMemorySecrets } from '@h1bot/contracts'
import type { EventEnvelope } from '@h1bot/contracts'
import { fixture, openRuntime, seedTask } from './helpers.js'

describe('RuntimePort.appendEvent', () => {
  test('writes a durable event with runtime-assigned id, seq and ts', async () => {
    const h = await fixture()
    try {
      const { taskId, botId } = await seedTask(h.runtime, h.workspace)
      const before = await h.runtime.history(taskId)

      await h.runtime.appendEvent(taskId, 'workflow.started', { workflowId: 'wf_1', step: 1 })

      const after = await h.runtime.history(taskId)
      expect(after).toHaveLength(before.length + 1)
      const appended = after.at(-1)!
      expect(appended).toMatchObject({
        taskId,
        botId,
        type: 'workflow.started',
        payload: { workflowId: 'wf_1', step: 1 },
      })
      expect(appended.id.length).toBeGreaterThan(0)
      expect(appended.seq).toBe((before.at(-1)?.seq ?? 0) + 1)
      expect(appended.ts).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  })

  test('notifies subscribers once and stops after unsubscribe', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const seen: EventEnvelope[] = []
      const unsubscribe = h.runtime.subscribe(taskId, (event) => seen.push(event))

      await h.runtime.appendEvent(taskId, 'workflow.step', { index: 1 })
      unsubscribe()
      await h.runtime.appendEvent(taskId, 'workflow.step', { index: 2 })

      expect(seen).toHaveLength(1)
      expect(seen[0]?.type).toBe('workflow.step')
      expect(seen[0]?.payload).toEqual({ index: 1 })
      const stored = await h.runtime.history(taskId)
      const appended = stored.filter((event) => event.type === 'workflow.step')
      expect(appended.map((event) => event.payload)).toEqual([{ index: 1 }, { index: 2 }])
    } finally {
      await h.close()
    }
  })

  test('rejects an unknown task without writing anything', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const before = await h.runtime.history(taskId)

      const rejected = h.runtime.appendEvent('task_missing', 'workflow.started', {})
      await expect(rejected).rejects.toBeInstanceOf(FatalError)
      await expect(rejected).rejects.toMatchObject({ code: 'unknown_task' })
      expect(await h.runtime.history(taskId)).toHaveLength(before.length)
    } finally {
      await h.close()
    }
  })

  test('rejects an empty event type', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const before = await h.runtime.history(taskId)

      for (const type of ['', '   ']) {
        const rejected = h.runtime.appendEvent(taskId, type, {})
        await expect(rejected).rejects.toBeInstanceOf(FatalError)
        await expect(rejected).rejects.toMatchObject({ code: 'invalid_event_type' })
      }
      expect(await h.runtime.history(taskId)).toHaveLength(before.length)
    } finally {
      await h.close()
    }
  })

  test('rejects a payload that cannot be stored as JSON', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const before = await h.runtime.history(taskId)
      const circular: Record<string, unknown> = {}
      circular.self = circular

      for (const payload of [circular, undefined, 1n] as unknown[]) {
        const rejected = h.runtime.appendEvent(taskId, 'workflow.failed', payload)
        await expect(rejected).rejects.toBeInstanceOf(FatalError)
        await expect(rejected).rejects.toMatchObject({ code: 'invalid_event_payload' })
      }
      expect(await h.runtime.history(taskId)).toHaveLength(before.length)
    } finally {
      await h.close()
    }
  })

  test('appended events survive a close/reopen and seq keeps increasing', async () => {
    const h = await fixture()
    const { taskId } = await seedTask(h.runtime, h.workspace)
    await h.runtime.appendEvent(taskId, 'workflow.started', { workflowId: 'wf_2' })
    const before = await h.runtime.history(taskId)
    const lastSeq = before.at(-1)?.seq ?? 0
    await h.runtime.close()

    const reopened = await openRuntime(h.dir)
    try {
      const after = await reopened.history(taskId)
      expect(after.at(-1)).toMatchObject({
        type: 'workflow.started',
        payload: { workflowId: 'wf_2' },
        seq: lastSeq,
      })
      await reopened.appendEvent(taskId, 'workflow.finished', { workflowId: 'wf_2' })
      const tail = await reopened.history(taskId, lastSeq)
      expect(tail.map((event) => event.type)).toEqual(['workflow.finished'])
      expect(tail.map((event) => event.seq)).toEqual([lastSeq + 1])
    } finally {
      await reopened.close()
      await h.close()
    }
  })

  test('redacts known secrets before persisting or notifying', async () => {
    const token = 'sk-live-append-secret-1234567890'
    const secrets = new InMemorySecrets()
    await secrets.set('automation.apiKey', token)
    const h = await fixture({ secrets })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const seen: EventEnvelope[] = []
      h.runtime.subscribe(taskId, (event) => seen.push(event))

      await h.runtime.appendEvent(taskId, 'workflow.log', { text: `using ${token}` })

      const history = await h.runtime.history(taskId)
      expect(JSON.stringify(history)).not.toContain(token)
      expect(JSON.stringify(seen)).not.toContain(token)
      expect(history.at(-1)?.payload).toEqual({ text: 'using [redacted]' })
    } finally {
      await h.close()
    }
  })
})
