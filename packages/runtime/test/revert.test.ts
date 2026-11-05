import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { FatalError } from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { fixture, seedTask, waitFor } from './helpers.js'

describe('R10 revert from a checkpoint (workspace changes)', () => {
  test('restores files and todo progress, then the task can resume', async () => {
    const file = 'notes.txt'
    const extra = 'extra.txt'
    let failed = false
    let h: Awaited<ReturnType<typeof fixture>>
    const runner: StepRunner = {
      async run(context) {
        if (context.todo.id === 't1') {
          writeFileSync(join(h.workspace, file), 'v2')
          return {}
        }
        writeFileSync(join(h.workspace, file), 'v3')
        if (!failed) {
          failed = true
          writeFileSync(join(h.workspace, extra), 'created during the bad step')
          throw new FatalError('bad edit', { code: 'bad_edit' })
        }
        return {}
      },
    }
    h = await fixture({ stepRunner: runner })
    try {
      writeFileSync(join(h.workspace, file), 'v1')
      const { taskId } = await seedTask(h.runtime, h.workspace, {
        todos: [
          { id: 't1', title: 'one' },
          { id: 't2', title: 'two' },
        ],
        maxStepAttempts: 1,
      })

      const firstRun = await h.runtime.runTask(taskId)
      expect(firstRun.status).toBe('failed')
      expect(readFileSync(join(h.workspace, file), 'utf8')).toBe('v3')
      expect(existsSync(join(h.workspace, extra))).toBe(true)

      const checkpoints = await h.runtime.listCheckpoints(taskId)
      const afterOne = checkpoints.find((checkpoint) => checkpoint.label === 'after one')
      expect(afterOne).toBeDefined()

      const report = await h.runtime.revert(taskId, afterOne!.id)
      expect(report.removed).toContain(extra)
      expect(readFileSync(join(h.workspace, file), 'utf8')).toBe('v2')
      expect(existsSync(join(h.workspace, extra))).toBe(false)

      const reverted = await h.runtime.getTask(taskId)
      expect(reverted?.todos.map((todo) => `${todo.id}:${todo.status}`)).toEqual([
        't1:done',
        't2:pending',
      ])

      const secondRun = await h.runtime.runTask(taskId)
      expect(secondRun.status).toBe('done')
      expect(readFileSync(join(h.workspace, file), 'utf8')).toBe('v3')
      expect(existsSync(join(h.workspace, extra))).toBe(false)
    } finally {
      await h.close()
    }
  })

  test('a checkpoint without a workspace snapshot cannot be reverted', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const { checkpointId } = await h.runtime.checkpoint(taskId, { state: { note: 'db only' } })
      await expect(h.runtime.revert(taskId, checkpointId)).rejects.toMatchObject({
        code: 'checkpoint_without_snapshot',
      })
    } finally {
      await h.close()
    }
  })

  test('revert is refused while the task has an active run', async () => {
    const runner: StepRunner = {
      async run(_context, signal) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve()
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))
      const running = h.runtime.runTask(taskId)
      await waitFor(() => events.includes('checkpoint.saved'))
      const checkpoints = await h.runtime.listCheckpoints(taskId)
      const target = checkpoints.at(-1)
      expect(target).toBeDefined()
      await expect(h.runtime.revert(taskId, target!.id)).rejects.toMatchObject({ code: 'task_running' })
      await h.runtime.cancel(taskId)
      await running
    } finally {
      await h.close()
    }
  })
})
