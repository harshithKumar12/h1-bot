import { describe, expect, test } from 'bun:test'
import {
  FatalError,
  H1BotError,
  NeedsApprovalError,
  RetryableError,
} from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { fixture, seedTask } from './helpers.js'

describe('R1 explicit task states and legal transitions', () => {
  test('only legal moves are accepted', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      expect((await h.runtime.getTask(taskId))?.state).toBe('queued')

      await h.runtime.transition(taskId, 'running')
      expect((await h.runtime.getTask(taskId))?.attempts).toBe(1)

      const illegal = h.runtime.transition(taskId, 'queued')
      await expect(illegal).rejects.toBeInstanceOf(FatalError)
      await expect(illegal).rejects.toMatchObject({ code: 'illegal_task_transition' })

      await h.runtime.transition(taskId, 'paused')
      await h.runtime.transition(taskId, 'cancelled')
      expect((await h.runtime.getTask(taskId))?.state).toBe('cancelled')

      await expect(h.runtime.transition(taskId, 'running')).rejects.toBeInstanceOf(FatalError)
    } finally {
      await h.close()
    }
  })

  test('cancelling a queued task is legal and terminal', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const cancelled = await h.runtime.cancel(taskId)
      expect(cancelled.state).toBe('cancelled')
      expect((await h.runtime.cancel(taskId)).state).toBe('cancelled')
    } finally {
      await h.close()
    }
  })
})

describe('R7 duplicate prevention', () => {
  test('idempotency key returns the original task', async () => {
    const h = await fixture()
    try {
      const bot = await h.runtime.createBot({ name: 'dup', model: { provider: 'deepseek', model: 'x' } })
      const input = {
        botId: bot.id,
        goal: 'only once',
        workspaceDir: h.workspace,
        permissionLevel: 'workspace_write' as const,
        model: { provider: 'deepseek', model: 'x' },
        idempotencyKey: 'create-once',
      }
      const first = await h.runtime.createTask(input)
      const second = await h.runtime.createTask(input)
      expect(second.id).toBe(first.id)
      expect(await h.runtime.listTasks({ botId: bot.id })).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test('runSideEffect replays the cached result', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      let calls = 0
      const first = await h.runtime.runSideEffect(taskId, 'send-email', async () => {
        calls += 1
        return { messageId: 'm1' }
      })
      const second = await h.runtime.runSideEffect(taskId, 'send-email', async () => {
        calls += 1
        return { messageId: 'm2' }
      })
      expect(calls).toBe(1)
      expect(second).toEqual(first)
    } finally {
      await h.close()
    }
  })

  test('a second runTask for the same task shares the active run', async () => {
    let calls = 0
    const runner: StepRunner = {
      async run() {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 60))
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const first = h.runtime.runTask(taskId)
      const second = h.runtime.runTask(taskId)
      expect(second).toBe(first)
      const [a, b] = await Promise.all([first, second])
      expect(a.status).toBe('done')
      expect(b.status).toBe('done')
      expect(calls).toBe(1)
    } finally {
      await h.close()
    }
  })
})

describe('R9 error classification', () => {
  test('retryable errors retry up to the cap then fail', async () => {
    let attempts = 0
    const runner: StepRunner = {
      async run() {
        attempts += 1
        throw new RetryableError('provider busy', { code: 'provider_busy' })
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { maxStepAttempts: 2 })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      const task = await h.runtime.getTask(taskId)
      expect(task?.state).toBe('failed')
      expect(task?.lastError?.kind).toBe('retryable')
      expect(task?.lastError?.code).toBe('provider_busy')
      expect(attempts).toBe(2)
      const steps = await h.runtime.listSteps(taskId)
      expect(steps).toHaveLength(1)
      expect(steps[0]?.attempts).toBe(2)
      const history = await h.runtime.history(taskId)
      expect(history.filter((event) => event.type === 'retry.scheduled')).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test('fatal errors are not retried', async () => {
    let attempts = 0
    const runner: StepRunner = {
      async run() {
        attempts += 1
        throw new FatalError('bad key', { code: 'key_rejected' })
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { maxStepAttempts: 5 })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect(attempts).toBe(1)
      expect((await h.runtime.getTask(taskId))?.lastError?.kind).toBe('fatal')
    } finally {
      await h.close()
    }
  })

  test('unknown errors fail closed as fatal', async () => {
    const runner: StepRunner = {
      async run() {
        throw new Error('weird failure')
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      await h.runtime.runTask(taskId)
      const task = await h.runtime.getTask(taskId)
      expect(task?.lastError?.kind).toBe('fatal')
      expect(task?.lastError?.code).toBe('unexpected')
    } finally {
      await h.close()
    }
  })

  test('needs_approval parks the task until a human decides', async () => {
    const resumedSteps: string[] = []
    let attempts = 0
    const runner: StepRunner = {
      async run(context) {
        attempts += 1
        if (attempts === 1) {
          throw new NeedsApprovalError('confirm shell', {
            code: 'confirm',
            details: { toolCall: { name: 'shell', input: { cmd: 'ls' } } },
          })
        }
        resumedSteps.push(context.step.id)
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))

      // HX1: the run returns instead of waiting; the pause is durable.
      const parked = await h.runtime.runTask(taskId)
      expect(parked.status).toBe('waiting_approval')
      expect((await h.runtime.getTask(taskId))?.state).toBe('waiting_approval')
      expect(attempts).toBe(1)
      const pausedStep = (await h.runtime.listSteps(taskId))[0]
      expect(pausedStep?.state).toBe('paused')

      // Running again before the decision must not execute the step.
      expect((await h.runtime.runTask(taskId)).status).toBe('waiting_approval')
      expect(attempts).toBe(1)

      const history = await h.runtime.history(taskId)
      const request = history.find((event) => event.type === 'approval.request')
      expect(request).toBeDefined()
      const requestId = (request!.payload as { requestId: string }).requestId
      await h.runtime.approve(taskId, requestId, 'approved')

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      expect(attempts).toBe(2)
      // The resume reuses the durable step row, so the approval scope still matches.
      expect(resumedSteps).toEqual([pausedStep!.id])
      expect(events).toContain('approval.resolved')
    } finally {
      await h.close()
    }
  })

  test('a rejected approval fails the task', async () => {
    const runner: StepRunner = {
      async run() {
        throw new H1BotError('needs_approval', 'need a human', { code: 'confirm' })
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))

      const parked = await h.runtime.runTask(taskId)
      expect(parked.status).toBe('waiting_approval')
      const history = await h.runtime.history(taskId)
      const request = history.find((event) => event.type === 'approval.request')
      expect(request).toBeDefined()
      const requestId = (request!.payload as { requestId: string }).requestId
      await h.runtime.approve(taskId, requestId, 'rejected')

      // The decision itself ends the task; nothing is resumed.
      const failed = await h.runtime.getTask(taskId)
      expect(failed?.state).toBe('failed')
      expect(failed?.lastError?.code).toBe('approval_rejected')

      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect((await h.runtime.getTask(taskId))?.lastError?.code).toBe('approval_rejected')
      expect(events).toContain('approval.resolved')
    } finally {
      await h.close()
    }
  })
})
