import { describe, expect, test } from 'bun:test'
import type { HarnessPort, ToolCall } from '@h1bot/contracts'
import { TieredPolicy } from '../../safety/src/index.js'
import type { StepRunner } from '../src/index.js'
import { cleanupDir, fixture, openRuntime, seedTask } from './helpers.js'

/**
 * HX15/F2: the per-bot autonomy ladder is durable state the gate reads on every
 * call, so changing it in the UI changes the next decision without a restart.
 */

const install: ToolCall = { name: 'shell', input: { argv: ['bun', 'add', 'left-pad'] } }

function runner(): StepRunner {
  return {
    async run(context) {
      context.useRun('run_autonomy')
      const result = await context.callTool(install)
      return { result }
    },
  }
}

/** Runs no tools of its own; the test drives every call through the runtime. */
function harness(): HarnessPort {
  return {
    async start() {
      return { runId: 'run_autonomy' }
    },
    async stream() {
      return undefined
    },
    async callTool() {
      return { ok: true, output: { ran: 'install' } }
    },
    async stop() {
      return undefined
    },
    isRunning() {
      return true
    },
  }
}

function policy(): TieredPolicy {
  return new TieredPolicy({ pathDirs: [], realPath: (target) => target })
}

describe('per-bot autonomy ladder (HX15)', () => {
  test('the gate reads the stored level, not the process default', async () => {
    const f = await fixture({ policy: policy(), stepRunner: runner(), harness: harness() })
    try {
      const strict = await seedTask(f.runtime, f.workspace, { todos: [{ id: 'one', title: 'Install' }] })
      // tier2 asks under act_within_limits, the default.
      expect(f.runtime.getAutonomy(strict.botId)).toBe('act_within_limits')
      expect((await f.runtime.runTask(strict.taskId)).status).toBe('waiting_approval')

      // The same tier2 call runs once the bot is allowed to act and report.
      f.runtime.setAutonomy(strict.botId, 'act_and_report')
      const second = await f.runtime.createTask(
        {
          botId: strict.botId,
          goal: 'install again',
          workspaceDir: f.workspace,
          permissionLevel: 'workspace_write',
          model: { provider: 'deepseek', model: 'deepseek-chat' },
        },
        { todos: [{ id: 'two', title: 'Install again' }] },
      )
      const result = await f.runtime.runTask(second.id)
      expect(result.status).toBe('done')
      expect(await f.runtime.listApprovals(second.id)).toHaveLength(0)

      const why = f.runtime.listPolicyDecisions(second.id)
      expect(why).toHaveLength(1)
      expect(why[0]).toMatchObject({ tool: 'shell', decision: 'allow', auto_approved: 1 })
    } finally {
      await f.close()
    }
  })

  test('the level survives a restart and an unknown level is refused', async () => {
    const dir = await (async () => {
      const f = await fixture({ policy: policy(), stepRunner: runner(), harness: harness() })
      const seeded = await seedTask(f.runtime, f.workspace, { todos: [{ id: 'one', title: 'Install' }] })
      f.runtime.setAutonomy(seeded.botId, 'draft_and_wait')
      expect(() => f.runtime.setAutonomy(seeded.botId, 'run_everything' as never)).toThrow()
      await f.runtime.close()
      return { dir: f.dir, botId: seeded.botId }
    })()
    try {
      const reopened = await openRuntime(dir.dir, { policy: policy(), stepRunner: runner(), harness: harness() })
      try {
        expect(reopened.getAutonomy(dir.botId)).toBe('draft_and_wait')
      } finally {
        await reopened.close()
      }
    } finally {
      cleanupDir(dir.dir)
    }
  })
})
