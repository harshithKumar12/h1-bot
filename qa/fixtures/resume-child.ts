/**
 * Q1 child process: the "app" that gets killed mid-run.
 *
 * It boots the real local server (lock, guard, SQLite runtime) with a step
 * runner that performs one idempotent tool side effect per todo. On the second
 * todo, when QA_CRASH=1, it kills its own process after the effect is committed,
 * leaving a live lease behind for the next boot to reclaim.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  InMemoryHarness,
  InMemoryPermission,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type ToolCallRequest,
  type ToolCallResult,
} from '../../packages/contracts/src/index.js'
import { DurableRuntime, type StepRunner } from '../../packages/runtime/src/index.js'
import { InMemorySecretStore, PermissionEngine } from '../../packages/safety/src/index.js'
import {
  loadServerConfig,
  startLocalServer,
} from '../../packages/runtime-server/src/index.js'
import { qaEntitlement, writeEntitlementCache } from '../support/env.js'

const journalPath = process.env.QA_JOURNAL
if (journalPath === undefined || journalPath === '') {
  throw new Error('QA_JOURNAL is required')
}

const journal = (line: string): void => {
  appendFileSync(journalPath, `${line}\n`)
}

const config = loadServerConfig(process.env)
writeEntitlementCache(config.entitlementCachePath, qaEntitlement({}, Date.now()))

const secrets = new InMemorySecretStore()
const permission = new PermissionEngine()

/**
 * The harness seam: records every real tool execution, with the idempotency
 * key the runtime passed, so the parent can prove no todo replayed its effect.
 */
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
    journal(`effect:${request.call.name}:${request.idempotencyKey ?? '-'}`)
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

const stepRunner: StepRunner = {
  async run(context) {
    journal(`step:${context.todo.id}`)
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
      { name: 'write_file', input: { path: `side-${context.todo.id}.txt`, content: 'qa' } },
      { idempotencyKey: `side-effect-${context.todo.id}` },
    )
    const crashTodo = process.env.QA_CRASH_TODO ?? 't2'
    if (process.env.QA_CRASH === '1' && context.todo.id === crashTodo) {
      journal('crash')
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
  dbPath: config.dbPath,
  harness,
  permission,
  secrets,
  workspaceRoot: config.workspaceRoot,
  snapshotDir: join(config.dataDir, 'snapshots'),
  leaseTtlMs: config.leaseTtlMs,
  heartbeatIntervalMs: config.heartbeatIntervalMs,
  stepRunner,
})

const handle = await startLocalServer({
  config,
  env: process.env,
  secrets,
  permission,
  harness,
  runtime,
  autoResume: true,
  writeDescriptor: true,
  logger: (line) => console.error(`[qa-child] ${line}`),
})

const stop = async (): Promise<void> => {
  try {
    await handle.close()
  } finally {
    await runtime.close()
    process.exit(0)
  }
}
process.on('SIGTERM', () => void stop())
process.on('SIGINT', () => void stop())
setInterval(() => undefined, 1 << 30)
