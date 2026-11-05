import { existsSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { FatalError } from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { fixture, openRuntime, seedTask, TEST_MODEL } from './helpers.js'

describe('G1/G2 bot CRUD and standing instructions', () => {
  test('create, edit and soft-delete a bot', async () => {
    const h = await fixture()
    try {
      const bot = await h.runtime.createBot({
        name: 'Researcher',
        instructions: 'Always cite sources.',
        model: TEST_MODEL,
      })
      expect(bot.name).toBe('Researcher')
      expect(bot.permissionLevel).toBe('workspace_write')
      expect((await h.runtime.getBot(bot.id))?.instructions).toBe('Always cite sources.')

      const updated = await h.runtime.updateBot(bot.id, {
        name: 'Senior researcher',
        instructions: 'Cite primary sources only.',
        permissionLevel: 'read_only',
      })
      expect(updated.name).toBe('Senior researcher')
      expect(updated.permissionLevel).toBe('read_only')
      expect(updated.instructions).toBe('Cite primary sources only.')

      const deleted = await h.runtime.deleteBot(bot.id)
      expect(deleted.deletedAt).toBeDefined()
      expect(await h.runtime.listBots()).toHaveLength(0)
      expect(await h.runtime.listBots({ includeDeleted: true })).toHaveLength(1)

      await expect(
        h.runtime.createTask({
          botId: bot.id,
          goal: 'cannot start',
          workspaceDir: h.workspace,
          permissionLevel: 'workspace_write',
          model: TEST_MODEL,
        }),
      ).rejects.toMatchObject({ code: 'bot_deleted' })
    } finally {
      await h.close()
    }
  })

  test('bot limit is enforced (G11)', async () => {
    const h = await fixture()
    try {
      const first = await h.runtime.createBot({ name: 'one', model: TEST_MODEL }, { maxBots: 2 })
      await h.runtime.createBot({ name: 'two', model: TEST_MODEL }, { maxBots: 2 })
      const limited = h.runtime.createBot({ name: 'three', model: TEST_MODEL }, { maxBots: 2 })
      await expect(limited).rejects.toBeInstanceOf(FatalError)
      await expect(limited).rejects.toMatchObject({ code: 'bot_limit_reached' })

      await h.runtime.deleteBot(first.id)
      const third = await h.runtime.createBot({ name: 'three', model: TEST_MODEL }, { maxBots: 2 })
      expect(third.name).toBe('three')
    } finally {
      await h.close()
    }
  })

  test('bot and task instructions reach the step runner', async () => {
    let seen: string | undefined
    const runner: StepRunner = {
      async run(context) {
        seen = context.instructions
        return {}
      },
    }
    const h = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(h.runtime, h.workspace, {
        botInstructions: 'Standing: answer in English.',
        instructions: 'Task: summarise the report.',
      })
      await h.runtime.runTask(taskId)
      expect(seen).toContain('Standing: answer in English.')
      expect(seen).toContain('Task: summarise the report.')
    } finally {
      await h.close()
    }
  })
})

describe('G5 persistent bot and task data in SQLite', () => {
  test('rows and events survive a close/reopen and seq keeps increasing', async () => {
    const h = await fixture()
    const { taskId, botId } = await seedTask(h.runtime, h.workspace, { todos: [{ id: 't', title: 'work' }] })
    await h.runtime.publish(taskId, 'diagnostic', { step: 'one' })
    await h.runtime.appendEvent(taskId, 'workflow.started', { workflowId: 'wf_1' })
    const before = await h.runtime.history(taskId)
    expect(before.at(-1)).toMatchObject({ type: 'workflow.started', payload: { workflowId: 'wf_1' } })
    const dbPath = h.runtime.dbPath
    expect(existsSync(dbPath)).toBe(true)
    await h.runtime.close()

    const reopened = await openRuntime(h.dir)
    try {
      expect((await reopened.getBot(botId))?.id).toBe(botId)
      const task = await reopened.getTask(taskId)
      expect(task?.todos[0]?.title).toBe('work')
      const after = await reopened.history(taskId)
      expect(after.length).toBeGreaterThanOrEqual(before.length)
      expect(after.at(-1)?.type).toBe('workflow.started')
      await reopened.publish(taskId, 'diagnostic', { step: 'two' })
      const withNew = await reopened.history(taskId)
      expect(withNew.at(-1)?.seq).toBe((after.at(-1)?.seq ?? 0) + 1)
    } finally {
      await reopened.close()
      await h.close()
    }
  })
})
