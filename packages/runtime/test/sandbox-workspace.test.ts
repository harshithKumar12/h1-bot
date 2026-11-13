import { describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileSandbox, InMemorySandboxStore } from '../../sandbox/src/index.js'
import type { StepContext, StepRunner } from '../src/index.js'
import { cleanupDir, fixture, seedTask, TEST_MODEL, todos } from './helpers.js'

/** Records the workspace each step was handed (HX6). */
function recordingRunner(): { runner: StepRunner; seen: StepContext[] } {
  const seen: StepContext[] = []
  return {
    runner: {
      async run(context) {
        seen.push(context)
        return {}
      },
    },
    seen,
  }
}

function sandboxRoot(): string {
  return mkdtempSync(join(tmpdir(), 'h1bot-sandbox-'))
}

describe('per-bot sandbox workspace (HX6)', () => {
  test('runs every step of a task in the bot sandbox folder', async () => {
    const { runner, seen } = recordingRunner()
    const sandbox = new FileSandbox({ store: new InMemorySandboxStore() })
    const root = sandboxRoot()
    const f = await fixture({ stepRunner: runner, sandbox, sandboxRoot: root })
    try {
      const { taskId, botId } = await seedTask(f.runtime, f.workspace, { todos: todos('one', 'two') })

      const result = await f.runtime.runTask(taskId)

      expect(result.status).toBe('done')
      expect(seen).toHaveLength(2)
      const sandboxes = await sandbox.list(botId)
      expect(sandboxes).toHaveLength(1)
      expect(seen[0]!.workspaceDir).toBe(sandboxes[0]!.workspaceDir)
      expect(seen[1]!.workspaceDir).toBe(sandboxes[0]!.workspaceDir)
      expect(seen[0]!.workspaceDir).not.toBe(f.workspace)
      const types = (await f.runtime.history(taskId)).map((event) => event.type)
      expect(types).toContain('sandbox.ready')
    } finally {
      await f.close()
      cleanupDir(root)
    }
  })

  test('reuses the same sandbox for a second task of the same bot', async () => {
    const { runner, seen } = recordingRunner()
    const sandbox = new FileSandbox({ store: new InMemorySandboxStore() })
    const root = sandboxRoot()
    const f = await fixture({ stepRunner: runner, sandbox, sandboxRoot: root })
    try {
      const bot = await f.runtime.createBot({ name: 'Same bot', model: TEST_MODEL })
      const create = (goal: string) =>
        f.runtime.createTask(
          {
            botId: bot.id,
            goal,
            workspaceDir: f.workspace,
            permissionLevel: 'workspace_write',
            model: TEST_MODEL,
          },
          { todos: todos(goal) },
        )
      const first = await create('one')
      await f.runtime.runTask(first.id)
      const second = await create('two')
      await f.runtime.runTask(second.id)

      expect(await sandbox.list(bot.id)).toHaveLength(1)
      expect(seen[1]!.workspaceDir).toBe(seen[0]!.workspaceDir)
    } finally {
      await f.close()
      cleanupDir(root)
    }
  })

  test('a bot with a configured folder keeps it and creates no sandbox', async () => {
    const { runner, seen } = recordingRunner()
    const sandbox = new FileSandbox({ store: new InMemorySandboxStore() })
    const root = sandboxRoot()
    const bound = mkdtempSync(join(tmpdir(), 'h1bot-bound-'))
    const f = await fixture({ stepRunner: runner, sandbox, sandboxRoot: root })
    try {
      const bot = await f.runtime.createBot({
        name: 'Bound bot',
        model: TEST_MODEL,
        permissionLevel: 'workspace_write',
      })
      f.runtime.attachSandbox(sandbox, root, (botId) => botId === bot.id)
      const task = await f.runtime.createTask(
        {
          botId: bot.id,
          goal: 'Write in the folder the user chose',
          workspaceDir: bound,
          permissionLevel: 'workspace_write',
          model: TEST_MODEL,
        },
        { todos: todos('one') },
      )

      const result = await f.runtime.runTask(task.id)

      expect(result.status).toBe('done')
      expect(seen).toHaveLength(1)
      expect(seen[0]!.workspaceDir).toBe(bound)
      expect(await sandbox.list(bot.id)).toHaveLength(0)
      const types = (await f.runtime.history(task.id)).map((event) => event.type)
      expect(types).not.toContain('sandbox.ready')
    } finally {
      await f.close()
      cleanupDir(root)
      cleanupDir(bound)
    }
  })

  test('leaves workspaceDir unset when no sandbox is configured', async () => {
    const { runner, seen } = recordingRunner()
    const f = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(f.runtime, f.workspace, { todos: todos('one') })
      await f.runtime.runTask(taskId)
      expect(seen[0]!.workspaceDir).toBeUndefined()
      expect(seen[0]!.task.workspaceDir).toBe(f.workspace)
    } finally {
      await f.close()
    }
  })

  test('refuses to run when a sandbox has no root', async () => {
    const { runner } = recordingRunner()
    const sandbox = new FileSandbox({ store: new InMemorySandboxStore() })
    const f = await fixture({ stepRunner: runner, sandbox })
    try {
      const { taskId } = await seedTask(f.runtime, f.workspace, { todos: todos('one') })
      const result = await f.runtime.runTask(taskId)
      expect(result.status).toBe('failed')
      expect(result.error).toMatchObject({ code: 'sandbox_root_missing' })
    } finally {
      await f.close()
    }
  })
})
