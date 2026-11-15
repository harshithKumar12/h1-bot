import { describe, expect, test } from 'bun:test'
import type { MemoryExport, StoredMemoryEntry } from '@h1bot/runtime'
import type { BotView } from '../src/index.js'
import { createTestServer, type TestServer } from './helpers.js'

interface MemoryView {
  readonly enabled: boolean
  readonly botId: string
  readonly botEnabled: boolean
  readonly usage: { readonly entries: number; readonly bytes: number; readonly budgetBytes: number }
  readonly entries: readonly StoredMemoryEntry[]
}

async function withServer<T>(
  memory: boolean,
  run: (server: TestServer) => Promise<T>,
): Promise<T> {
  const server = await createTestServer({ memory })
  try {
    return await run(server)
  } finally {
    await server.close()
  }
}

async function createBot(server: TestServer): Promise<BotView> {
  return server.json<BotView>('POST', '/api/bots', { name: 'Memory Bot' })
}

describe('memory routes (M1/FB8)', () => {
  test('with the flag off every memory route is the same unknown route as before', async () => {
    await withServer(false, async (server) => {
      const bot = await createBot(server)
      for (const [method, path] of [
        ['GET', `/api/memory?botId=${bot.id}`],
        ['POST', '/api/memory'],
        ['GET', `/api/memory/export?botId=${bot.id}`],
      ] as const) {
        const response = await server.request(method, path, method === 'GET' ? undefined : {})
        expect(response.status).toBe(404)
        expect(await response.json()).toMatchObject({ error: { code: 'unknown_route' } })
      }
    })
  })

  test('a bot is listed as off until the user opts in', async () => {
    await withServer(true, async (server) => {
      const bot = await createBot(server)
      const before = await server.json<MemoryView>('GET', `/api/memory?botId=${bot.id}`)
      expect(before.enabled).toBe(true)
      expect(before.botEnabled).toBe(false)
      expect(before.entries).toEqual([])

      const enabled = await server.json<{ botEnabled: boolean }>('PUT', '/api/memory/opt-in', {
        botId: bot.id,
        enabled: true,
      })
      expect(enabled.botEnabled).toBe(true)

      const after = await server.json<MemoryView>('GET', `/api/memory?botId=${bot.id}`)
      expect(after.botEnabled).toBe(true)
    })
  })

  test('create, edit, search, export and forget go through the store', async () => {
    await withServer(true, async (server) => {
      const bot = await createBot(server)
      await server.json('PUT', '/api/memory/opt-in', { botId: bot.id, enabled: true })

      const created = await server.json<StoredMemoryEntry>('POST', '/api/memory', {
        botId: bot.id,
        key: 'deploy-target',
        value: { region: 'eu-west-1' },
        tags: ['ops'],
      })
      expect(created.scopeId).toBe(bot.id)
      expect(created.kind).toBe('fact')

      const found = await server.json<StoredMemoryEntry[]>(
        'GET',
        `/api/memory/search?botId=${bot.id}&q=staging`,
      )
      expect(found).toEqual([])
      const byRegion = await server.json<StoredMemoryEntry[]>(
        'GET',
        `/api/memory/search?botId=${bot.id}&q=eu`,
      )
      expect(byRegion.map((entry) => entry.id)).toEqual([created.id])

      const edited = await server.json<StoredMemoryEntry>(
        'PATCH',
        `/api/memory/${created.id}`,
        { value: { region: 'us-east-1' }, tags: ['ops', 'edited'] },
      )
      expect(edited.value).toEqual({ region: 'us-east-1' })
      expect(edited.tags).toContain('edited')

      const exported = await server.json<MemoryExport>(
        'GET',
        `/api/memory/export?botId=${bot.id}`,
      )
      expect(exported.version).toBe(1)
      expect(exported.entries.map((entry) => entry.key)).toEqual(['deploy-target'])

      const deleted = await server.json<{ deleted: boolean }>('DELETE', `/api/memory/${created.id}`)
      expect(deleted.deleted).toBe(true)
      const empties = await server.json<MemoryView>('GET', `/api/memory?botId=${bot.id}`)
      expect(empties.entries).toEqual([])

      const missing = await server.request('DELETE', `/api/memory/${created.id}`)
      expect(missing.status).toBe(404)
    })
  })

  test('workflow proposals are listed, then confirmed or dismissed by id', async () => {
    await withServer(true, async (server) => {
      const bot = await createBot(server)
      await server.json('PUT', '/api/memory/opt-in', { botId: bot.id, enabled: true })
      const proposal = await server.json<StoredMemoryEntry>('POST', '/api/memory', {
        botId: bot.id,
        key: 'workflow:test',
        kind: 'workflow',
        value: { name: 'A learned workflow', todos: [{ title: 'step one' }] },
      })
      expect(proposal.status).toBe('proposed')

      const listed = await server.json<StoredMemoryEntry[]>(
        'GET',
        `/api/memory/workflows?botId=${bot.id}&status=proposed`,
      )
      expect(listed.map((entry) => entry.id)).toEqual([proposal.id])

      const confirmed = await server.json<StoredMemoryEntry>(
        'POST',
        `/api/memory/workflows/${proposal.id}/confirm`,
        { botId: bot.id },
      )
      expect(confirmed.status).toBe('confirmed')

      const dismissed = await server.json<StoredMemoryEntry>(
        'POST',
        `/api/memory/workflows/${proposal.id}/dismiss`,
        { botId: bot.id },
      )
      expect(dismissed.status).toBe('dismissed')
    })
  })

  test('a request without a bot, or a write before opt-in, is a clear 400', async () => {
    await withServer(true, async (server) => {
      const missing = await server.request('GET', '/api/memory')
      expect(missing.status).toBe(400)
      expect(await missing.json()).toMatchObject({ error: { code: 'invalid_bot' } })

      const bot = await createBot(server)
      const blocked = await server.request('POST', '/api/memory', {
        botId: bot.id,
        key: 'tone',
        value: 'brief',
      })
      expect(blocked.status).toBe(400)
      expect(await blocked.json()).toMatchObject({ error: { code: 'memory_bot_disabled' } })
    })
  })
})
