import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, test } from 'bun:test'
import { InMemoryHarness, InMemoryPermission } from '@h1bot/contracts'
import type {
  EventEnvelope,
  HarnessPort,
  HarnessRun,
  HarnessStartOptions,
  ToolCallRequest,
  ToolCallResult,
} from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { cleanupDir, makeTempDir, makeWorkspace, openRuntime } from './helpers.js'

class ParentHarness implements HarnessPort {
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

describe('crash injection: kill mid-step and resume from checkpoint', () => {
  test('the task resumes, does not repeat finished work and does not replay the side effect', async () => {
    const dir = makeTempDir('h1bot-crash-')
    const workspace = makeWorkspace(dir)
    const dbPath = join(dir, 'runtime.db')
    const journalPath = join(dir, 'journal.log')
    writeFileSync(journalPath, '')
    const fixture = join(import.meta.dir, 'fixtures', 'crash-child.ts')

    try {
      const child = spawnSync(process.execPath, [fixture, dbPath, workspace, journalPath], {
        encoding: 'utf8',
        timeout: 30_000,
      })
      expect(child.status).not.toBe(0)

      const lines = readFileSync(journalPath, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line !== '')
      const taskLine = lines.find((line) => line.startsWith('task:'))
      expect(taskLine).toBeDefined()
      const taskId = taskLine!.slice('task:'.length)
      expect(lines.filter((line) => line === 'step:t1')).toHaveLength(1)
      expect(lines.filter((line) => line === 'effect:write')).toHaveLength(1)

      const harness = new ParentHarness()
      let parentRanFirst = 0
      const runner: StepRunner = {
        async run(context) {
          if (context.todo.id === 't1') parentRanFirst += 1
          if (context.todo.id === 't2') {
            const run = await harness.start({
              taskId: context.task.id,
              botId: context.task.botId,
              goal: context.todo.title,
              workspaceDir: context.task.workspaceDir,
              model: context.task.model,
              permissionLevel: context.task.permissionLevel,
            })
            context.useRun(run.runId)
            await context.callTool(
              { name: 'write', input: { path: 'side.txt' } },
              { idempotencyKey: 'side-effect' },
            )
          }
          return {}
        },
      }

      const runtime = await openRuntime(dir, {
        harness,
        permission: new InMemoryPermission(),
        stepRunner: runner,
      })
      try {
        const recovery = await runtime.recoverInterrupted()
        expect(recovery.resumable).toContain(taskId)
        const before = await runtime.getTask(taskId)
        expect(before?.state).toBe('running')
        expect(before?.todos.map((todo) => `${todo.id}:${todo.status}`)).toEqual([
          't1:done',
          't2:in_progress',
        ])

        const result = await runtime.runTask(taskId)
        expect(result.status).toBe('done')
        expect((await runtime.getTask(taskId))?.state).toBe('done')
        expect(parentRanFirst).toBe(0)
        expect(harness.effects).toBe(0)

        const steps = await runtime.listSteps(taskId)
        const secondStep = steps.find((step) => step.todoId === 't2')
        expect(secondStep?.attempts).toBe(2)
        expect(secondStep?.state).toBe('done')
        const checkpoints = await runtime.listCheckpoints(taskId)
        expect(checkpoints.length).toBeGreaterThanOrEqual(3)
      } finally {
        await runtime.close()
      }

      const after = readFileSync(journalPath, 'utf8')
      expect(after.split('effect:write').length - 1).toBe(1)
    } finally {
      cleanupDir(dir)
    }
  })
})
