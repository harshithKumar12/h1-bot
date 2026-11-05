/**
 * Crash-injection child. Runs a real task on a real SQLite file, completes the
 * first todo, starts the second, performs an idempotent tool side effect and
 * then kills the process mid-step. The parent test proves resume.
 */
import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { InMemoryHarness, InMemoryPermission } from '@h1bot/contracts'
import type {
  EventEnvelope,
  HarnessPort,
  HarnessRun,
  HarnessStartOptions,
  ToolCallRequest,
  ToolCallResult,
} from '@h1bot/contracts'
import { DurableRuntime } from '../../src/index.js'
import type { StepRunner } from '../../src/index.js'

const [dbPath, workspaceDir, journalPath] = process.argv.slice(2)
if (!dbPath || !workspaceDir || !journalPath) throw new Error('missing fixture arguments')

const journal = (line: string): void => {
  appendFileSync(journalPath, `${line}\n`)
}

class JournalHarness implements HarnessPort {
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
    journal(`effect:${request.call.name}`)
    return this.inner.callTool(request)
  }

  stop(runId: string): Promise<void> {
    return this.inner.stop(runId)
  }

  isRunning(runId: string): boolean {
    return this.inner.isRunning(runId)
  }
}

const harness = new JournalHarness()

const runner: StepRunner = {
  async run(context) {
    journal(`step:${context.todo.id}`)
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
      try {
        process.kill(process.pid, 'SIGKILL')
      } catch {
        process.exit(137)
      }
    }
    return {}
  },
}

const runtime = await DurableRuntime.open({
  dbPath,
  harness,
  permission: new InMemoryPermission(),
  stepRunner: runner,
  snapshotDir: join(dirname(dbPath), 'snapshots'),
  leaseTtlMs: 5_000,
  heartbeatIntervalMs: 100,
})
const bot = await runtime.createBot({
  name: 'crash bot',
  model: { provider: 'deepseek', model: 'deepseek-chat' },
})
const task = await runtime.createTask(
  {
    botId: bot.id,
    goal: 'crash test',
    workspaceDir,
    permissionLevel: 'workspace_write',
    model: { provider: 'deepseek', model: 'deepseek-chat' },
  },
  {
    todos: [
      { id: 't1', title: 'first' },
      { id: 't2', title: 'second' },
    ],
  },
)
journal(`task:${task.id}`)
await runtime.runTask(task.id)
throw new Error('the fixture was supposed to crash before finishing')
