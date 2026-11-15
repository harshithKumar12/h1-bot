import { describe, expect, it, vi } from 'vitest'
import type { EventEnvelope } from '@h1bot/contracts'
import { HttpDesktopBackend, createLiveDesktop, readInjectedServer } from '../src/bridge/live'
import { HttpRuntimePort } from '../src/bridge/runtime-port'
import { HttpSecretsPort } from '../src/bridge/secrets-port'
import { HttpEntitlementPort } from '../src/bridge/entitlement'
import { LocalApiClient, LocalApiError, parseSseJson } from '../src/bridge/http'
import { SseParser } from '../src/bridge/sse'
import { eventsToThread } from '../src/bridge/threads'
import { configureLinks, LINKS, resetLinks } from '../src/renderer/config/links'

const TARGET = { url: 'http://127.0.0.1:49152', token: 'launch-token-0123456789' }

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    body: null,
  } as unknown as Response
}

function event(overrides: Partial<EventEnvelope> & { type: string; payload: unknown }): EventEnvelope {
  return {
    id: 'evt_1',
    taskId: 'task_1',
    botId: 'bot_1',
    seq: 1,
    ts: 1000,
    ...overrides,
  } as EventEnvelope
}

const SERVER_LINKS = {
  website: 'https://h1bot.test',
  pricing: 'https://h1bot.test/pricing',
  download: 'https://h1bot.test/download',
  account: 'https://h1bot.test/account',
  computers: 'https://h1bot.test/account/computers',
  pairing: 'https://h1bot.test/device',
}

describe('SSE parsing', () => {
  it('reassembles frames split across chunks and ignores keep-alives', () => {
    const parser = new SseParser()
    expect(parser.push(': connected\n\nid: a\nevent: task.state\ndata: {"a"')).toEqual([])
    const messages = parser.push(':1}\n\n: ping\n\n')
    expect(messages).toEqual([{ id: 'a', event: 'task.state', data: '{"a":1}' }])
  })

  it('joins multi-line data and handles CRLF frames', () => {
    const parser = new SseParser()
    const messages = parser.push('data: one\r\ndata: two\r\n\r\n')
    expect(messages).toEqual([{ data: 'one\ntwo' }])
  })
})

describe('LocalApiClient', () => {
  it('sends the bearer token and never puts it in the URL', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        return jsonResponse({ ok: true })
      },
    })
    await client.get('/api/health')
    const first = calls.at(0)
    if (first === undefined) throw new Error('expected one request')
    expect(first.url).toBe('http://127.0.0.1:49152/api/health')
    expect(first.url).not.toContain(TARGET.token)
    expect((first.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TARGET.token}`)
    expect(first.init.body).toBeUndefined()
  })

  it('sends JSON content-type and a body for body methods', async () => {
    const calls: RequestInit[] = []
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async (_url, init) => {
        calls.push(init)
        return jsonResponse({ saved: true })
      },
    })
    await client.post('/api/secrets', { key: 'model.openai-compatible.apiKey', value: 'v' })
    const headers = calls[0]?.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/json')
    expect(calls[0]?.body).toBe(JSON.stringify({ key: 'model.openai-compatible.apiKey', value: 'v' }))

    await client.delete('/api/bots/bot_1')
    expect(calls[1]?.body).toBe('{}')
  })

  it('turns an error envelope into a stable code', async () => {
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () => jsonResponse({ error: { code: 'plan_blocked', message: 'No.' } }, 403),
    })
    await expect(client.post('/api/bots')).rejects.toMatchObject({ status: 403, code: 'plan_blocked' })
  })

  it('streams SSE messages through the same authenticated client', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('id: 1\nevent: task.state\ndata: {"seq":1}\n\n'))
        controller.enqueue(encoder.encode('id: 2\ndata: {"seq":2}\n\n'))
        controller.close()
      },
    })
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () =>
        ({ ok: true, status: 200, body, json: async () => null, text: async () => '' }) as unknown as Response,
    })
    const messages = await new Promise<string[]>((resolve, reject) => {
      const seen: string[] = []
      const timer = setTimeout(() => reject(new Error('stream timed out')), 2000)
      client.openStream('/api/events/stream', (message) => {
        seen.push(message.data)
        if (seen.length === 2) {
          clearTimeout(timer)
          resolve(seen)
        }
      }, reject)
    })
    expect(messages).toEqual(['{"seq":1}', '{"seq":2}'])
    expect(parseSseJson<{ seq: number }>({ data: '{"seq":3}' })).toEqual({ seq: 3 })
  })
})

describe('HttpRuntimePort', () => {
  it('creates, starts and reads tasks over HTTP', async () => {
    const paths: string[] = []
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async (url, init) => {
        paths.push(`${init.method} ${new URL(url).pathname}`)
        if (url.endsWith('/api/tasks')) return jsonResponse({ id: 'task_1', botId: 'bot_1' }, 201)
        if (url.endsWith('/transition')) return jsonResponse({ id: 'task_1', state: 'running' })
        return jsonResponse({ id: 'task_1', state: 'running' })
      },
    })
    const runtime = new HttpRuntimePort(client)
    const task = await runtime.createTask({
      botId: 'bot_1',
      goal: 'Do it',
      workspaceDir: 'C:\\work',
      permissionLevel: 'read_only',
      model: { provider: 'openai-compatible', model: 'example-model' },
    })
    expect(task.id).toBe('task_1')
    await runtime.transition('task_1', 'running')
    expect(paths).toContain('POST /api/tasks')
    expect(paths).toContain('POST /api/tasks/task_1/transition')
  })

  it('returns null when the task does not exist', async () => {
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () => jsonResponse({ error: { code: 'unknown_task', message: 'No.' } }, 404),
    })
    await expect(new HttpRuntimePort(client).getTask('missing')).resolves.toBeNull()
  })
})

describe('HttpSecretsPort', () => {
  it('stores names only and refuses to read values', async () => {
    const bodies: unknown[] = []
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async (_url, init) => {
        if (init.method === 'GET') return jsonResponse(['model.openai-compatible.apiKey'])
        bodies.push(JSON.parse(String(init.body)))
        return jsonResponse({ saved: true })
      },
    })
    const secrets = new HttpSecretsPort(client)
    await secrets.set('model.openai-compatible.apiKey', 'sk-secret')
    expect(await secrets.has('model.openai-compatible.apiKey')).toBe(true)
    expect(bodies).toContainEqual({ key: 'model.openai-compatible.apiKey', value: 'sk-secret' })
    await expect(secrets.get('model.openai-compatible.apiKey')).rejects.toBeInstanceOf(LocalApiError)
    await secrets.delete('model.openai-compatible.apiKey')
    expect(bodies).toContainEqual({ key: 'model.openai-compatible.apiKey' })
  })
})

describe('entitlement checks (A7)', () => {
  const active = {
    accountId: 'acct_1',
    plan: 'free',
    status: 'active',
    botLimit: 1,
    botsUsed: 0,
    deviceLimit: 1,
    trialEndsAt: null,
    periodEndsAt: null,
    features: { automation: false, integrations: false },
    updatedAt: 0,
  }

  it('allows a bot under the limit and blocks a full plan', async () => {
    let botsUsed = 0
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () => jsonResponse({ entitlement: { ...active, botsUsed }, online: true }),
    })
    const port = new HttpEntitlementPort(client, () => 1000)
    expect(await port.canCreateBot('acct_1')).toBe(true)
    botsUsed = 1
    expect(await port.canCreateBot('acct_1')).toBe(false)
    expect(await port.canStartTask('acct_1')).toBe(true)
  })

  it('blocks new work when the plan expired but leaves history readable', async () => {
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () =>
        jsonResponse({ entitlement: { ...active, status: 'expired', botsUsed: 0 }, online: true }),
    })
    const port = new HttpEntitlementPort(client, () => 1000)
    expect(await port.canCreateBot('acct_1')).toBe(false)
    expect(await port.canStartTask('acct_1')).toBe(false)
  })
})

describe('thread mapping', () => {
  it('maps messages, tools, checkpoints and resolved approvals in order', () => {
    const items = eventsToThread(
      {
        task_1: [
          event({ id: 'e1', seq: 1, ts: 10, type: 'task.created', payload: { goal: 'Ship it' } }),
          event({
            id: 'e2',
            seq: 2,
            ts: 20,
            type: 'tool.call',
            payload: { call: { name: 'Bash', input: { command: 'npm test' } }, decision: 'allow' },
          }),
          event({ id: 'e3', seq: 3, ts: 30, type: 'checkpoint.saved', payload: { checkpointId: 'cp1', label: 'Saved' } }),
          event({
            id: 'e4',
            seq: 4,
            ts: 40,
            type: 'approval.request',
            payload: { requestId: 'req_1', toolCall: { name: 'Write', input: { path: 'a.txt' } }, reason: 'Needs a write' },
          }),
          event({
            id: 'e5',
            seq: 5,
            ts: 50,
            type: 'approval.resolved',
            payload: { requestId: 'req_1', outcome: 'approved' },
          }),
        ],
      },
      { task_1: { workspaceDir: 'C:\\work' } },
    )

    expect(items.map((item) => item.kind)).toEqual(['message', 'tool', 'checkpoint', 'approval'])
    expect(items[0]).toMatchObject({ role: 'user', text: 'Ship it' })
    expect(items[1]).toMatchObject({ name: 'Bash', summary: 'npm test' })
    expect(items[3]).toMatchObject({
      workspaceDir: 'C:\\work',
      operation: 'a.txt',
      reason: 'Needs a write',
      outcome: 'approved',
      decidedAt: 50,
    })
  })

  it('shows a failed run as an agent message instead of a raw stack', () => {
    const items = eventsToThread(
      { task_1: [event({ type: 'error', payload: { kind: 'fatal', message: 'Network failed' } })] },
      {},
    )
    expect(items[0]).toMatchObject({
      kind: 'message',
      role: 'agent',
      text: 'Stopped (fatal): Network failed',
    })
  })

  it('settles an ask from approval.expired and from an expired broker resolution', () => {
    const ask = event({
      id: 'e1',
      seq: 1,
      ts: 10,
      type: 'approval.request',
      payload: { requestId: 'req_1', toolCall: { name: 'Write', input: { path: 'a.txt' } } },
    })
    const swept = eventsToThread(
      {
        task_1: [
          ask,
          event({ id: 'e2', seq: 2, ts: 20, type: 'approval.expired', payload: { requestId: 'req_1' } }),
        ],
      },
      { task_1: { workspaceDir: 'C:\\work' } },
    )
    expect(swept[0]).toMatchObject({ kind: 'approval', expired: true, decidedAt: 20 })
    expect(swept[0]?.kind === 'approval' ? swept[0].outcome : undefined).toBeUndefined()

    const broker = eventsToThread(
      {
        task_1: [
          { ...ask, id: 'e3' },
          event({
            id: 'e4',
            seq: 2,
            ts: 30,
            type: 'approval.resolved',
            payload: { requestId: 'req_1', outcome: 'rejected', reason: 'expired' },
          }),
        ],
      },
      { task_1: { workspaceDir: 'C:\\work' } },
    )
    // The gate's timeout must not read as a human rejection.
    expect(broker[0]).toMatchObject({ kind: 'approval', expired: true, decidedAt: 30 })
    expect(broker[0]?.kind === 'approval' ? broker[0].outcome : 'none').toBeUndefined()
  })

  it('settles an unresolved ask from the durable task state after a crash', () => {
    const ask = event({
      id: 'e1',
      seq: 1,
      ts: 10,
      type: 'approval.request',
      payload: { requestId: 'req_1', toolCall: { name: 'Write', input: { path: 'a.txt' } } },
    })
    for (const state of ['done', 'cancelled', 'failed']) {
      const items = eventsToThread(
        { task_1: [ask] },
        { task_1: { workspaceDir: 'C:\\work', state, updatedAt: 5_000 } },
      )
      expect(items[0]).toMatchObject({ kind: 'approval', expired: true, decidedAt: 5_000 })
    }
  })

  it('uses the live gate to settle orphans, but only for a paused or queued task', () => {
    const ask = event({
      id: 'e1',
      seq: 1,
      ts: 10,
      type: 'approval.request',
      payload: { requestId: 'req_1', toolCall: { name: 'Write', input: { path: 'a.txt' } } },
    })
    const empty = new Set<string>()

    // A pause whose ask the restarted gate no longer holds is stale.
    const paused = eventsToThread(
      { task_1: [ask] },
      { task_1: { workspaceDir: 'C:\\work', state: 'paused', liveApprovalIds: empty } },
    )
    expect(paused[0]).toMatchObject({ expired: true })

    // A running task may hold a durable ask the in-memory gate never saw.
    const running = eventsToThread(
      { task_1: [ask] },
      { task_1: { workspaceDir: 'C:\\work', state: 'running', liveApprovalIds: empty } },
    )
    expect(running[0]?.kind === 'approval' ? running[0].expired : undefined).toBeUndefined()
    expect(running[0]?.kind === 'approval' ? running[0].outcome : undefined).toBeUndefined()

    // The gate still holding the id keeps the card actionable.
    const live = eventsToThread(
      { task_1: [ask] },
      {
        task_1: {
          workspaceDir: 'C:\\work',
          state: 'paused',
          liveApprovalIds: new Set(['req_1']),
        },
      },
    )
    expect(live[0]?.kind === 'approval' ? live[0].expired : true).toBeUndefined()
  })
})

async function expiredPlanFetch(url: string): Promise<Response> {
  if (url.endsWith('/api/entitlement')) {
    return jsonResponse({
      accountId: 'acct_1',
      entitlement: {
        accountId: 'acct_1',
        plan: 'free',
        status: 'expired',
        botLimit: 1,
        botsUsed: 1,
        deviceLimit: 1,
        trialEndsAt: null,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
        updatedAt: 1,
      },
      online: true,
    })
  }
  if (url.endsWith('/api/bootstrap')) {
    return jsonResponse({
      account: { email: '', name: '', initials: '?', computers: 0 },
      entitlement: null,
      plan: { accountId: 'acct_1', entitlement: null, online: true, stale: false, fetchedAt: 1, error: null },
      connectivity: { online: true, leaseExpiresAt: null },
      links: SERVER_LINKS,
      bots: [],
      tasks: [],
      events: {},
    })
  }
  return jsonResponse({})
}

describe('live desktop wiring', () => {
  it('builds deps from a bootstrap snapshot and keeps links from the server', async () => {
    const calls: string[] = []
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(new URL(url).pathname)
      if (url.endsWith('/api/bootstrap')) {
        return jsonResponse({
          account: { email: 'ada@studio.dev', name: 'Ada Rao', initials: 'AR', computers: 2 },
          entitlement: {
            accountId: 'acct_1',
            plan: 'monthly',
            status: 'active',
            botLimit: 10,
            botsUsed: 1,
            deviceLimit: 2,
            trialEndsAt: null,
            periodEndsAt: 99_999,
            features: { automation: true, integrations: false },
            updatedAt: 1,
          },
          plan: { accountId: 'acct_1', entitlement: null, online: true, stale: false, fetchedAt: 1, error: null },
          connectivity: { online: true, leaseExpiresAt: null },
          links: SERVER_LINKS,
          bots: [
            {
              id: 'bot_1',
              name: 'Ledger',
              initials: 'LE',
              tint: 'pink',
              status: 'running',
              lastActivity: 'Working',
              lastActivityAt: 10,
              unread: 0,
              workspaceDir: 'C:\\work',
              permissionLevel: 'workspace_write',
              model: { provider: 'openai-compatible', model: 'example-model' },
              standingInstructions: '',
            },
          ],
          tasks: [{ id: 'task_1', botId: 'bot_1', workspaceDir: 'C:\\work', todos: [] }],
          events: {
            task_1: [event({ type: 'task.created', payload: { goal: 'Ship it' } })],
          },
        })
      }
      return jsonResponse({})
    }

    const live = await createLiveDesktop({ target: TARGET, fetchImpl: fetchImpl as typeof fetch })
    expect(calls).toContain('/api/bootstrap')
    expect(live.links.website).toBe('https://h1bot.test')
    expect(live.deps.bots).toHaveLength(1)
    expect(live.deps.threads.bot_1?.[0]).toMatchObject({ kind: 'message', text: 'Ship it' })
    expect(live.deps.backend).toBeInstanceOf(HttpDesktopBackend)
  })

  it('refreshes bots and blocks new work from the cached plan', async () => {
    const live = await createLiveDesktop({ target: TARGET, fetchImpl: expiredPlanFetch as typeof fetch })
    const backend = live.backend
    expect(await backend.canCreateBot()).toBe(false)
    expect(await backend.canStartTask()).toBe(false)
    await expect(backend.refresh()).resolves.toMatchObject({ bots: [] })
  })

  it('exports the diagnostics bundle without secret values', async () => {
    const client = new LocalApiClient(TARGET, {
      fetchImpl: async () =>
        jsonResponse({ report: { errors: [] }, bots: [], tasks: [], events: {}, secretNames: ['model.openai-compatible.apiKey'] }),
    })
    const backend = new HttpDesktopBackend(client, SERVER_LINKS, () => 0)
    await expect(backend.exportDiagnostics()).resolves.toMatchObject({ secretNames: ['model.openai-compatible.apiKey'] })
  })

  it('accepts only loopback injection with a launch token', () => {
    expect(readInjectedServer(TARGET)).toEqual(TARGET)
    expect(readInjectedServer({ url: 'http://example.com:49152', token: TARGET.token })).toBeNull()
    expect(readInjectedServer({ url: TARGET.url, token: 'short' })).toBeNull()
    expect(readInjectedServer(null)).toBeNull()
  })

  it('carries real routines from bootstrap and patches their state', async () => {
    const calls: { method: string; path: string }[] = []
    const routine = {
      id: 'trg_1',
      botId: 'bot_1',
      name: 'Nightly tidy',
      cadence: 'Every day at 09:00',
      nextRun: '2026-11-06 09:00 UTC',
      state: 'scheduled',
    }
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname
      calls.push({ method: init?.method ?? 'GET', path })
      if (path === '/api/bootstrap') {
        return jsonResponse({
          account: { email: 'ada@studio.dev', name: 'Ada Rao', initials: 'AR', computers: 1 },
          entitlement: {
            accountId: 'acct_1',
            plan: 'monthly',
            status: 'active',
            botLimit: 10,
            botsUsed: 0,
            deviceLimit: 2,
            trialEndsAt: null,
            periodEndsAt: 99_999,
            features: { automation: true, integrations: false },
            updatedAt: 1,
          },
          plan: { accountId: 'acct_1', entitlement: null, online: true, stale: false, fetchedAt: 1, error: null },
          connectivity: { online: true, leaseExpiresAt: null },
          links: SERVER_LINKS,
          bots: [],
          tasks: [],
          events: {},
          routines: [routine],
        })
      }
      if (path.startsWith('/api/automation/triggers/')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { enabled?: boolean }
        return jsonResponse({ ...routine, state: body.enabled === true ? 'scheduled' : 'paused' })
      }
      return jsonResponse({})
    }

    const live = await createLiveDesktop({ target: TARGET, fetchImpl: fetchImpl as typeof fetch })
    expect(live.deps.routines).toHaveLength(1)
    expect(live.deps.routines[0]?.cadence).toBe('Every day at 09:00')

    const paused = await live.backend.setRoutineState('trg_1', 'paused')
    expect(paused.state).toBe('paused')
    expect(calls).toContainEqual({ method: 'PATCH', path: '/api/automation/triggers/trg_1' })
  })
})

describe('renderer links', () => {
  it('replaces every placeholder origin from the server config', () => {
    resetLinks()
    configureLinks(SERVER_LINKS)
    expect(LINKS.website).toBe('https://h1bot.test')
    expect(LINKS.pairing).toBe('https://h1bot.test/device')
    resetLinks()
    expect(LINKS.website).toBe('https://h1bot.app')
  })
})

describe('descriptor', () => {
  it('validates the file written by the server', async () => {
    const { parseDescriptor } = await import('../src/bridge/descriptor')
    expect(parseDescriptor({ ...TARGET, host: '127.0.0.1', port: 1, token: 'short' })).toBeNull()
    expect(parseDescriptor({ ...TARGET, host: '127.0.0.1', port: 49152, pid: 2, version: '1', startedAt: 3 })).toMatchObject({
      url: TARGET.url,
      port: 49152,
    })
  })
})
