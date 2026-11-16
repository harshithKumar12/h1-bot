import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { EventEnvelope, Task } from '@h1bot/contracts'
import { act, screen, within } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { eventsToThread } from '../src/bridge/threads'
import type { BotRecord } from '../src/renderer/data/types'
import { makeDeps, renderWorkspace } from './helpers'

const KEY = 'sk-model-errors-ui-test-key'
const ENDPOINT = 'https://private-model-errors.example/v1'
const REJECTED = 'Model endpoint rejected the request'
const cases = [
  [401, REJECTED, 'fatal'],
  [403, REJECTED, 'fatal'],
  [402, REJECTED, 'fatal'],
  [429, 'Model endpoint rate limited the request (retry budget exhausted after 3 attempts)', 'retryable'],
  [503, 'Model endpoint is unavailable (retry budget exhausted after 3 attempts)', 'retryable'],
  ['empty', 'Model endpoint returned an empty or malformed response', 'retryable'],
  ['timeout', 'Model endpoint timed out (retry budget exhausted after 3 attempts)', 'retryable'],
] as const

interface PersistedRun {
  readonly status: (typeof cases)[number][0]
  readonly bot: BotRecord
  readonly task: Task
  readonly history: EventEnvelope[]
}

let records: PersistedRun[]

beforeAll(() => {
  // SQLite runs in Bun; jsdom consumes the real records after a database reopen.
  const root = [path.resolve(process.cwd(), '../..'), process.cwd()]
    .find((dir) => existsSync(path.join(dir, 'packages/runtime/test/helpers.ts')))
  if (root === undefined) throw new Error('the durable model-error fixture could not be located')
  const child = spawnSync(path.basename(process.execPath).toLowerCase().startsWith('bun') ? process.execPath : 'bun', ['--eval', `
    import { InMemoryPermission, InMemorySecrets } from './packages/contracts/src/index.ts'
    import { createHarnessAdapter } from './packages/harness-adapter/src/adapter.ts'
    import { TEST_MODEL_REF, TEST_SECRET_KEY, testProviders } from './packages/harness-adapter/test/fixtures.ts'
    import { fixture, openRuntime } from './packages/runtime/test/helpers.ts'
    import { toBotView } from './packages/runtime-server/src/views.ts'
    const records = []
    for (const status of ${JSON.stringify(cases.map(([status]) => status))}) {
      const secrets = new InMemorySecrets()
      await secrets.set(TEST_SECRET_KEY, ${JSON.stringify(KEY)})
      const harness = createHarnessAdapter({
        secrets, permission: new InMemoryPermission(), providers: testProviders(),
        core: async ({ onEvent }) => ({
          async start() {
            queueMicrotask(() => onEvent(status === 'empty'
              ? { type: 'session.execution.succeeded', data: {} }
              : { type: 'session.step.failed', data: { error: {
                  type: status === 'timeout' ? 'provider.timeout' : 'provider.internal',
                  status: typeof status === 'number' ? status : undefined,
                  message: 'rejected ' + ${JSON.stringify(KEY)} + ' at ' + ${JSON.stringify(ENDPOINT)},
                } } }))
            return { sessionId: 'model-errors-ui' }
          },
          async interrupt() {}, async close() {},
        }),
      })
      const h = await fixture({ harness, secrets })
      try {
        const bot = await h.runtime.createBot({ name: 'Endpoint ' + status, model: TEST_MODEL_REF })
        const task = await h.runtime.createTask({
          botId: bot.id, goal: 'Finish the work', workspaceDir: h.workspace,
          model: TEST_MODEL_REF, permissionLevel: 'workspace_write',
        }, { maxStepAttempts: 3 })
        await h.runtime.runTask(task.id)
        await h.runtime.close()
        const reopened = await openRuntime(h.dir)
        try {
          const savedTask = await reopened.getTask(task.id)
          records.push({ status, bot: toBotView(await reopened.getBot(bot.id), [savedTask], savedTask.workspaceDir),
            task: savedTask, history: await reopened.history(task.id) })
        } finally { await reopened.close() }
      } finally { await h.close() }
    }
    console.log(JSON.stringify(records))
  `], {
    cwd: root,
    encoding: 'utf8', timeout: 20_000,
  })
  expect(child.error).toBeUndefined()
  expect(child.status, child.stderr).toBe(0)
  expect(child.stdout).not.toContain(KEY)
  expect(child.stdout).not.toContain(ENDPOINT)
  records = JSON.parse(child.stdout)
  expect(records).toHaveLength(cases.length)
}, 30_000)

describe('persisted model endpoint failures in the workspace', () => {
  it.each(cases)('%s shows its safe reason in history, the bot row and the thread', async (status, reason, kind) => {
    const record = records.find((run) => run.status === status)!
    expect(record.task.state).toBe('failed')
    expect(record.task.lastError).toMatchObject({ kind, message: reason })
    expect(record.history.some((event) => event.type === 'error' &&
      (event.payload as { message?: string }).message === reason)).toBe(true)
    expect(record.history.some((event) => event.type === 'task.state' &&
      (event.payload as { to?: string }).to === 'done')).toBe(false)

    const bot = record.bot
    expect(bot.status).toBe('needs_you')
    expect(bot.lastActivity).toBe(reason)
    const deps = await makeDeps({ includeBots: false })
    await act(async () => {
      renderWorkspace({ ...deps, bots: [bot], threads: {
        [bot.id]: eventsToThread({ [record.task.id]: record.history }, {
          [record.task.id]: { workspaceDir: record.task.workspaceDir, state: record.task.state },
        }),
      } })
    })

    const row = screen.getByRole('button', { name: new RegExp(`^Endpoint ${status}\\.`) })
    expect(row).toHaveTextContent(reason)
    expect(row).not.toHaveAccessibleName(/Needs approval/)
    expect(within(row).getByRole('img', { name: 'Needs attention' })).toBeInTheDocument()
    const thread = screen.getByRole('region', { name: `Conversation with ${bot.name}` })
    expect(within(thread).getAllByText(`Stopped (${kind} · ${record.task.lastError!.code}): ${reason}`).length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toContain(KEY)
    expect(document.body.textContent).not.toContain(ENDPOINT)
  })

  it('still labels a pending approval as waiting for approval', async () => {
    const deps = await makeDeps()
    await act(async () => { renderWorkspace(deps) })
    const row = screen.getByRole('button', { name: /^Build bot\./ })
    expect(row).toHaveAccessibleName(/Needs approval/)
    expect(within(row).getByRole('img', { name: 'Waiting for approval' })).toBeInTheDocument()
  })
})
