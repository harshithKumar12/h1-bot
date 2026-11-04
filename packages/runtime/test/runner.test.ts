import { describe, expect, test } from 'bun:test'
import { FatalError, RetryableError } from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { fixture, seedTask, todos, waitFor } from './helpers.js'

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

describe('G10 todo-list driver', () => {
  test('works every todo until the task is complete', async () => {
    const order: string[] = []
    const runner: StepRunner = {
      async run(context) {
        order.push(context.todo.title)
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('one', 'two', 'three') })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      expect(order).toEqual(['one', 'two', 'three'])

      const task = await h.runtime.getTask(taskId)
      expect(task?.state).toBe('done')
      expect(task?.todos.map((todo) => todo.status)).toEqual(['done', 'done', 'done'])

      const progress = h.runtime.getProgress(taskId)
      expect(progress.totalTodos).toBe(3)
      expect(progress.doneTodos).toBe(3)
      expect(progress.steps).toBe(3)

      const checkpoints = await h.runtime.listCheckpoints(taskId)
      expect(checkpoints).toHaveLength(6)
      expect(checkpoints.map((checkpoint) => (checkpoint.state as { phase: string }).phase)).toEqual([
        'before',
        'after',
        'before',
        'after',
        'before',
        'after',
      ])
    } finally {
      await h.close()
    }
  })

  test('a step can append a follow-up todo and the driver keeps going', async () => {
    let followed = false
    const runner: StepRunner = {
      async run(context) {
        if (!followed) {
          followed = true
          context.addTodo({ id: 'follow-up', title: 'follow up' })
        }
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('start') })
      await h.runtime.runTask(taskId)
      const task = await h.runtime.getTask(taskId)
      expect(task?.todos.map((todo) => todo.title)).toEqual(['start', 'follow up'])
      expect(task?.todos.every((todo) => todo.status === 'done')).toBe(true)
      expect((await h.runtime.listSteps(taskId))).toHaveLength(2)
    } finally {
      await h.close()
    }
  })
})

describe('G3/R12 multiple bots at once', () => {
  test('runAll processes different bots concurrently', async () => {
    let active = 0
    let peak = 0
    const runner: StepRunner = {
      async run() {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 80))
        active -= 1
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner, maxConcurrency: 2 })
    try {
      const botA = await h.runtime.createBot({ name: 'A', model: { provider: 'deepseek', model: 'x' } })
      const botB = await h.runtime.createBot({ name: 'B', model: { provider: 'deepseek', model: 'x' } })
      for (const bot of [botA, botB]) {
        await h.runtime.createTask({
          botId: bot.id,
          goal: `work for ${bot.name}`,
          workspaceDir: h.workspace,
          permissionLevel: 'workspace_write',
          model: { provider: 'deepseek', model: 'x' },
        })
      }
      const results = await h.runtime.runAll()
      expect(results).toHaveLength(2)
      expect(results.every((result) => result.status === 'done')).toBe(true)
      expect(peak).toBe(2)
      expect(await h.runtime.listTasks({ state: 'done' })).toHaveLength(2)
    } finally {
      await h.close()
    }
  })
})

describe('G8 execution and progress tracking', () => {
  test('requires_approval progress and events are visible while waiting', async () => {
    const h = await fixture()
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('one') })
      await h.runtime.transition(taskId, 'running')
      await h.runtime.transition(taskId, 'waiting_approval')
      const progress = h.runtime.getProgress(taskId)
      expect(progress.state).toBe('waiting_approval')
      expect(progress.currentTodoId).toBe('todo-1')
      const history = await h.runtime.history(taskId)
      expect(history.some((event) => event.type === 'task.state')).toBe(true)
    } finally {
      await h.close()
    }
  })
})

describe('R4 controlled retries', () => {
  test('a transient failure succeeds on a later attempt', async () => {
    let attempts = 0
    const runner: StepRunner = {
      async run() {
        attempts += 1
        if (attempts < 3) throw new RetryableError('busy', { code: 'provider_busy' })
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { maxStepAttempts: 3 })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      expect(attempts).toBe(3)
      const steps = await h.runtime.listSteps(taskId)
      expect(steps[0]?.attempts).toBe(3)
      const retries = (await h.runtime.history(taskId)).filter(
        (event) => event.type === 'retry.scheduled',
      )
      expect(retries).toHaveLength(2)
    } finally {
      await h.close()
    }
  })

  test('task attempts are capped across runs', async () => {
    let calls = 0
    const runner: StepRunner = {
      async run() {
        calls += 1
        throw new FatalError('nope', { code: 'nope' })
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { maxAttempts: 1, maxStepAttempts: 1 })
      const first = await h.runtime.runTask(taskId)
      expect(first.status).toBe('failed')
      expect(calls).toBe(1)
      const second = await h.runtime.runTask(taskId)
      expect(second.status).toBe('failed')
      expect(calls).toBe(1)
      const history = await h.runtime.history(taskId)
      expect(history.some((event) => event.type === 'diagnostic')).toBe(true)
    } finally {
      await h.close()
    }
  })
})

describe('R5 step and task timeouts', () => {
  test('a hung step is timed out and failed', async () => {
    const runner: StepRunner = {
      async run() {
        await new Promise<never>(() => undefined)
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, {
        stepTimeoutMs: 40,
        maxStepAttempts: 1,
      })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      const task = await h.runtime.getTask(taskId)
      expect(task?.lastError?.code).toBe('step_timeout')
      expect(task?.lastError?.kind).toBe('retryable')
    } finally {
      await h.close()
    }
  })

  test('a task deadline fails the whole task even mid-step', async () => {
    const runner: StepRunner = {
      async run(_context, signal) {
        await delay(300, signal)
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, {
        taskTimeoutMs: 60,
        stepTimeoutMs: 5_000,
        maxStepAttempts: 5,
      })
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect((await h.runtime.getTask(taskId))?.lastError?.code).toBe('task_timeout')
    } finally {
      await h.close()
    }
  })
})

describe('R6 cancellation', () => {
  test('cancel stops a running step and the task stays cancelled', async () => {
    const runner: StepRunner = {
      async run(_context, signal) {
        await delay(500, signal)
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('long') })
      const events: string[] = []
      h.runtime.subscribe(taskId, (event) => events.push(event.type))
      const running = h.runtime.runTask(taskId)
      await waitFor(() => events.includes('step.start'))
      await h.runtime.cancel(taskId)
      const result = await running
      expect(result.status).toBe('cancelled')
      expect((await h.runtime.getTask(taskId))?.state).toBe('cancelled')
      const steps = await h.runtime.listSteps(taskId)
      expect(steps[0]?.state).toBe('cancelled')
    } finally {
      await h.close()
    }
  })
})

describe('G9 long-running tasks', () => {
  test('heartbeat keeps the lease while a step runs past the TTL', async () => {
    const runner: StepRunner = {
      async run(_context, signal) {
        await delay(200, signal)
        return {}
      },
    }
    const h = await fixture({
      stepRunner: runner,
      leaseTtlMs: 80,
      heartbeatIntervalMs: 25,
    })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace)
      const result = await h.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      expect((await h.runtime.getTask(taskId))?.lease).toBeUndefined()
    } finally {
      await h.close()
    }
  })
})
