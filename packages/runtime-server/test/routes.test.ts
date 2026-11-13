import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BotView, TaskDetail } from '../src/index.js'
import { createTestServer, type TestServer, type TestServerOptions } from './helpers.js'

async function withServer<T>(
  options: TestServerOptions,
  run: (server: TestServer) => Promise<T>,
): Promise<T> {
  const server = await createTestServer(options)
  try {
    return await run(server)
  } finally {
    await server.close()
  }
}

async function createBot(server: TestServer): Promise<BotView> {
  return server.json<BotView>('POST', '/api/bots', { name: 'Routes Bot' })
}

function writeWorkspace(dir: string, relative: string, content: string): string {
  const target = join(dir, relative)
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, content)
  return target
}

describe('checkpoint routes (R2/R10)', () => {
  test('lists checkpoints and diffs them against the live workspace', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      writeWorkspace(bot.workspaceDir, 'same.txt', 'unchanged')
      writeWorkspace(bot.workspaceDir, 'change.txt', 'before')
      writeWorkspace(bot.workspaceDir, 'gone.txt', 'remove me')
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Snapshot the workspace',
      })
      const saved = await server.runtime.checkpoint(
        task.id,
        { label: 'before edit', state: { todos: task.todos } },
        { snapshotWorkspace: true },
      )

      writeWorkspace(bot.workspaceDir, 'change.txt', 'after')
      writeWorkspace(bot.workspaceDir, 'added.txt', 'new file')
      rmSync(join(bot.workspaceDir, 'gone.txt'))

      const list = await server.json<
        { id: string; label?: string; hasSnapshot: boolean; files?: number }[]
      >('GET', `/api/tasks/${task.id}/checkpoints`)
      const entry = list.find((checkpoint) => checkpoint.id === saved.checkpointId)
      expect(entry?.label).toBe('before edit')
      expect(entry?.hasSnapshot).toBe(true)
      expect(entry?.files).toBe(3)

      const diff = await server.json<{
        files: { path: string; status: string; beforeBytes: number | null; afterBytes: number | null }[]
        truncated: boolean
      }>('GET', `/api/tasks/${task.id}/checkpoints/${saved.checkpointId}/diff`)
      expect(diff.truncated).toBe(false)
      const status = Object.fromEntries(diff.files.map((file) => [file.path, file.status]))
      expect(status).toEqual({
        'added.txt': 'added',
        'change.txt': 'modified',
        'gone.txt': 'removed',
      })
      const modified = diff.files.find((file) => file.path === 'change.txt')
      expect(modified?.beforeBytes).toBe(6)
      expect(modified?.afterBytes).toBe(5)
    })
  })

  test('reverts only with confirm and restores files and todos', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      writeWorkspace(bot.workspaceDir, 'change.txt', 'before')
      writeWorkspace(bot.workspaceDir, 'gone.txt', 'restore me')
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Revert the workspace',
        todos: [{ title: 'Original step', status: 'done' }],
      })
      const saved = await server.runtime.checkpoint(
        task.id,
        { label: 'safe point', state: { todos: task.todos } },
        { snapshotWorkspace: true },
      )

      writeWorkspace(bot.workspaceDir, 'change.txt', 'after')
      writeWorkspace(bot.workspaceDir, 'added.txt', 'remove me')
      rmSync(join(bot.workspaceDir, 'gone.txt'))
      await server.json('PUT', `/api/tasks/${task.id}/todos`, {
        todos: [{ title: 'Changed step', status: 'pending' }],
      })

      const unconfirmed = await server.request(
        'POST',
        `/api/tasks/${task.id}/checkpoints/${saved.checkpointId}/revert`,
        {},
      )
      expect(unconfirmed.status).toBe(400)
      expect(((await unconfirmed.json()) as { error: { code: string } }).error.code).toBe(
        'confirmation_required',
      )

      const reverted = await server.json<{ restored: string[]; removed: string[] }>(
        'POST',
        `/api/tasks/${task.id}/checkpoints/${saved.checkpointId}/revert`,
        { confirm: true },
      )
      expect(reverted.restored.toSorted()).toEqual(['change.txt', 'gone.txt'])
      expect(reverted.removed).toEqual(['added.txt'])
      expect(readFileSync(join(bot.workspaceDir, 'change.txt'), 'utf8')).toBe('before')
      expect(readFileSync(join(bot.workspaceDir, 'gone.txt'), 'utf8')).toBe('restore me')
      expect(existsSync(join(bot.workspaceDir, 'added.txt'))).toBe(false)

      const todos = await server.json<{ title: string }[]>('GET', `/api/tasks/${task.id}/todos`)
      expect(todos.map((todo) => todo.title)).toEqual(['Original step'])

      const events = await server.json<{ type: string }[]>('GET', `/api/tasks/${task.id}/events`)
      expect(events.some((event) => event.type === 'checkpoint.reverted')).toBe(true)

      const after = await server.json<{ files: unknown[] }>(
        'GET',
        `/api/tasks/${task.id}/checkpoints/${saved.checkpointId}/diff`,
      )
      expect(after.files).toEqual([])
    })
  })

  test('refuses a running task and a checkpoint without a snapshot', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      writeWorkspace(bot.workspaceDir, 'file.txt', 'one')
      const task = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Guard reverts',
      })
      const withSnapshot = await server.runtime.checkpoint(
        task.id,
        { label: 'with snapshot' },
        { snapshotWorkspace: true },
      )
      const withoutSnapshot = await server.runtime.checkpoint(task.id, { label: 'metadata only' })

      const noSnapshot = await server.request(
        'GET',
        `/api/tasks/${task.id}/checkpoints/${withoutSnapshot.checkpointId}/diff`,
      )
      expect(noSnapshot.status).toBe(400)
      expect(((await noSnapshot.json()) as { error: { code: string } }).error.code).toBe(
        'checkpoint_without_snapshot',
      )

      await server.runtime.transition(task.id, 'running')
      const running = await server.request(
        'POST',
        `/api/tasks/${task.id}/checkpoints/${withSnapshot.checkpointId}/revert`,
        { confirm: true },
      )
      expect(running.status).toBe(409)
      expect(((await running.json()) as { error: { code: string } }).error.code).toBe('task_running')
    })
  })

  test('rejects a checkpoint that belongs to another task', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      writeWorkspace(bot.workspaceDir, 'file.txt', 'one')
      const first = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'First',
      })
      const second = await server.json<TaskDetail>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'Second',
      })
      const saved = await server.runtime.checkpoint(
        first.id,
        { label: 'first only' },
        { snapshotWorkspace: true },
      )

      const response = await server.request(
        'GET',
        `/api/tasks/${second.id}/checkpoints/${saved.checkpointId}/diff`,
      )
      expect(response.status).toBe(404)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'unknown_checkpoint',
      )
    })
  })
})

describe('workspace tree route', () => {
  test('walks the bot workspace, ignores dependency folders and honours depth', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      writeWorkspace(bot.workspaceDir, 'src/a.ts', 'a')
      writeWorkspace(bot.workspaceDir, 'src/nested/b.ts', 'b')
      writeWorkspace(bot.workspaceDir, '.git/config', 'ignored')
      writeWorkspace(bot.workspaceDir, 'node_modules/pkg/index.js', 'ignored')
      writeWorkspace(bot.workspaceDir, '.h1bot/cache', 'ignored')

      const shallow = await server.json<{
        path: string
        entries: { path: string; depth: number; type: string }[]
      }>('GET', `/api/workspace/tree?botId=${bot.id}&depth=0`)
      expect(shallow.path).toBe('.')
      expect(shallow.entries.map((entry) => entry.path)).toEqual(['src'])
      expect(shallow.entries.every((entry) => entry.depth === 0)).toBe(true)

      const tree = await server.json<{ entries: { path: string }[]; truncated: boolean }>(
        'GET',
        `/api/workspace/tree?botId=${bot.id}&path=src&depth=2`,
      )
      expect(tree.truncated).toBe(false)
      expect(tree.entries.map((entry) => entry.path).toSorted()).toEqual([
        'src/a.ts',
        'src/nested',
        'src/nested/b.ts',
      ])
    })
  })

  test('walks the folder a bot is bound to and refuses to leave it', async () => {
    await withServer({}, async (server) => {
      const boundDir = join(server.dir, 'bound-folder')
      mkdirSync(boundDir, { recursive: true })
      writeWorkspace(boundDir, 'notes/report.md', '# bound')
      const bot = await server.json<BotView>('POST', '/api/bots', {
        name: 'Bound Bot',
        workspaceDir: boundDir,
      })
      expect(bot.workspaceDir).toBe(boundDir)

      const tree = await server.json<{ entries: { path: string }[] }>(
        'GET',
        `/api/workspace/tree?botId=${bot.id}&depth=1`,
      )
      expect(tree.entries.map((entry) => entry.path)).toContain('notes/report.md')

      const escape = await server.request(
        'GET',
        `/api/workspace/tree?botId=${bot.id}&path=${encodeURIComponent('../')}`,
      )
      expect(escape.status).toBe(400)
      expect(((await escape.json()) as { error: { code: string } }).error.code).toBe(
        'workspace_escape',
      )
    })
  })

  test('refuses traversal outside the workspace and unknown bots', async () => {
    await withServer({}, async (server) => {
      const bot = await createBot(server)
      const escape = await server.request(
        'GET',
        `/api/workspace/tree?botId=${bot.id}&path=${encodeURIComponent('../')}`,
      )
      expect(escape.status).toBe(400)
      expect(((await escape.json()) as { error: { code: string } }).error.code).toBe(
        'workspace_escape',
      )

      expect((await server.request('GET', '/api/workspace/tree')).status).toBe(400)
      expect((await server.request('GET', '/api/workspace/tree?botId=bot_missing')).status).toBe(404)
    })
  })
})

describe('automation MCP and pairing routes', () => {
  test('lists MCP servers for an entitled account', async () => {
    await withServer({}, async (server) => {
      const servers = await server.json<unknown[]>('GET', '/api/automation/mcp/servers')
      expect(servers).toEqual([])
    })
  })

  test('fails closed without the integrations feature or a paired account', async () => {
    await withServer({ entitlement: { features: { automation: true, integrations: false } } }, async (server) => {
      const response = await server.request('GET', '/api/automation/mcp/servers')
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'integrations_not_entitled',
      )
    })

    await withServer({ entitlement: null }, async (server) => {
      const response = await server.request('GET', '/api/automation/mcp/servers')
      expect(response.status).toBe(403)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'account_required',
      )
    })
  })

  test('reports pairing status from the entitlement cache', async () => {
    await withServer({}, async (server) => {
      expect(await server.json('GET', '/api/pairing')).toEqual({
        paired: true,
        accountId: 'acct_test',
        controlPlaneConfigured: false,
      })
    })

    await withServer({ entitlement: null }, async (server) => {
      expect(await server.json('GET', '/api/pairing')).toEqual({
        paired: false,
        accountId: null,
        controlPlaneConfigured: false,
      })
    })
  })
})
