import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelRef } from '@h1bot/contracts'
import { DurableRuntime } from '../src/index.js'
import type { RuntimeOptions, TaskOverrides, TodoInput } from '../src/index.js'

export const TEST_MODEL: ModelRef = { provider: 'deepseek', model: 'deepseek-chat' }

export function makeTempDir(prefix = 'h1bot-runtime-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function makeWorkspace(dir: string): string {
  const workspace = join(dir, 'workspace')
  mkdirSync(workspace, { recursive: true })
  return workspace
}

export async function openRuntime(
  dir: string,
  overrides: Partial<RuntimeOptions> = {},
): Promise<DurableRuntime> {
  return DurableRuntime.open({
    dbPath: join(dir, 'runtime.db'),
    snapshotDir: join(dir, 'snapshots'),
    heartbeatIntervalMs: 25,
    leaseTtlMs: 150,
    retryBaseDelayMs: 2,
    ...overrides,
  })
}

export function cleanupDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  } catch {
    // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
  }
}

export interface Fixture {
  readonly dir: string
  readonly workspace: string
  readonly runtime: DurableRuntime
  close(): Promise<void>
}

export async function fixture(overrides: Partial<RuntimeOptions> = {}): Promise<Fixture> {
  const dir = makeTempDir()
  const workspace = makeWorkspace(dir)
  const runtime = await openRuntime(dir, overrides)
  return {
    dir,
    workspace,
    runtime,
    async close() {
      try {
        await runtime.close()
      } catch {
        // Closing twice is harmless in tests.
      }
      cleanupDir(dir)
    },
  }
}

export interface Seeded {
  readonly botId: string
  readonly taskId: string
}

export async function seedTask(
  runtime: DurableRuntime,
  workspace: string,
  options: TaskOverrides & { botName?: string; botInstructions?: string } = {},
): Promise<Seeded> {
  const bot = await runtime.createBot({
    name: options.botName ?? 'Test bot',
    model: TEST_MODEL,
    permissionLevel: 'workspace_write',
    ...(options.botInstructions === undefined ? {} : { instructions: options.botInstructions }),
  })
  const task = await runtime.createTask(
    {
      botId: bot.id,
      goal: 'test goal',
      workspaceDir: workspace,
      permissionLevel: 'workspace_write',
      model: TEST_MODEL,
    },
    {
      ...(options.todos === undefined ? {} : { todos: options.todos }),
      ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      ...(options.maxStepAttempts === undefined ? {} : { maxStepAttempts: options.maxStepAttempts }),
      ...(options.stepTimeoutMs === undefined ? {} : { stepTimeoutMs: options.stepTimeoutMs }),
      ...(options.taskTimeoutMs === undefined ? {} : { taskTimeoutMs: options.taskTimeoutMs }),
    },
  )
  return { botId: bot.id, taskId: task.id }
}

export function todos(...titles: string[]): TodoInput[] {
  return titles.map((title, index) => ({ id: `todo-${index + 1}`, title }))
}

export async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
