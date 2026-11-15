import { describe, expect, test } from 'bun:test'
import type { BrowserBackend, BrowserBackendOpenOptions, BrowserBackendSession } from '@h1bot/automation'
import type { BrowserElement } from '@h1bot/contracts'
import { createTestServer, type TestServer } from './helpers.js'

class FakePage {
  url = 'about:blank'
  title = 'Fake page'
  elements: BrowserElement[] = [
    { ref: 'e1', role: 'button', name: 'Continue' },
    { ref: 'e2', role: 'textbox', name: 'Your name' },
  ]
  readonly clicked: string[] = []
  readonly scrolled: number[] = []

  async navigate(url: string): Promise<void> {
    this.url = url
    this.title = `Page at ${url}`
  }

  async snapshot(sessionId: string, at: number) {
    return { sessionId, url: this.url, title: this.title, text: 'Fake page text', elements: this.elements, at }
  }

  async click(ref: string): Promise<void> {
    this.clicked.push(ref)
  }

  async type(_ref: string, _text: string): Promise<void> {
    return undefined
  }

  async press(_key: string): Promise<void> {
    return undefined
  }

  async scroll(dy: number): Promise<void> {
    this.scrolled.push(dy)
  }

  async screenshot(sessionId: string, at: number) {
    return { sessionId, mimeType: 'image/png' as const, data: 'iVBORw0KGgo=', byteLength: 12, at }
  }

  async close(): Promise<void> {
    return undefined
  }
}

class FakeBackend implements BrowserBackend {
  readonly page = new FakePage()
  readonly opened: BrowserBackendOpenOptions[] = []

  async open(options: BrowserBackendOpenOptions): Promise<BrowserBackendSession> {
    this.opened.push(options)
    return { processId: 99, page: this.page }
  }
}

async function withServer(
  options: Parameters<typeof createTestServer>[0],
  run: (server: TestServer) => Promise<void>,
): Promise<void> {
  const server = await createTestServer(options)
  try {
    await run(server)
  } finally {
    await server.close()
  }
}

describe('browser routes behind the browser-driver flag', () => {
  test('with the flag off the route says so and nothing launches', async () => {
    await withServer({ browserBackend: new FakeBackend() }, async (server) => {
      const status = await server.json<{ enabled: boolean; session: unknown }>(
        'GET',
        '/api/browser/session?botId=bot_1',
      )
      expect(status).toEqual({ enabled: false, session: null })

      const open = await server.request('POST', '/api/browser/session', { botId: 'bot_1' })
      expect(open.status).toBe(404)
      const body = (await open.json()) as { error: { code: string } }
      expect(body.error.code).toBe('browser_disabled')
    })
  })

  test('open, act, screenshot, take-over and close', async () => {
    const backend = new FakeBackend()
    await withServer(
      { browserBackend: backend, features: { 'browser-driver': true } },
      async (server) => {
        const bot = await server.json<{ id: string }>('POST', '/api/bots', { name: 'Browser bot' })

        const before = await server.json<{ enabled: boolean; session: unknown }>(
          'GET',
          `/api/browser/session?botId=${bot.id}`,
        )
        expect(before).toEqual({ enabled: true, session: null })

        const session = await server.json<{ sessionId: string; url: string; title: string; snapshot: { elements: BrowserElement[] } }>(
          'POST',
          '/api/browser/session',
          { botId: bot.id, url: 'https://example.com/docs' },
        )
        expect(session.sessionId).toBeTruthy()
        expect(session.url).toBe('https://example.com/docs')
        expect(session.title).toContain('Page at')
        expect(backend.opened).toHaveLength(1)

        const clicked = await server.json<{ session: { url: string }; snapshot: { text: string } }>(
          'POST',
          '/api/browser/act',
          { botId: bot.id, action: { kind: 'click', ref: 'e1' } },
        )
        expect(clicked.snapshot.text).toBe('Fake page text')
        expect(backend.page.clicked).toEqual(['e1'])

        const shot = await server.json<{ mimeType: string; data: string; byteLength: number }>(
          'GET',
          `/api/browser/screenshot?botId=${bot.id}`,
        )
        expect(shot.mimeType).toBe('image/png')
        expect(shot.data.length).toBeGreaterThan(0)
        expect(shot.byteLength).toBe(12)

        const live = await server.request('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'wait', ms: 50000 },
        })
        expect(live.status).toBe(400)

        const held = await server.json<{ holder: { id: string }; sessionId: string }>(
          'POST',
          '/api/browser/takeover/begin',
          { botId: bot.id, holder: { id: 'user_1', kind: 'user' } },
        )
        expect(held.holder.id).toBe('user_1')

        const blocked = await server.request('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'scroll', dy: 100 },
        })
        expect(blocked.status).toBe(409)
        const blockedBody = (await blocked.json()) as { error: { code: string } }
        expect(blockedBody.error.code).toBe('browser_takeover_active')

        await server.json('POST', '/api/browser/takeover/end', {
          botId: bot.id,
          holder: { id: 'user_1', kind: 'user' },
        })
        await server.json('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'scroll', dy: 100 },
        })
        expect(backend.page.scrolled).toEqual([100])

        await server.json('POST', '/api/browser/session/close', { botId: bot.id })
        const after = await server.json<{ session: unknown }>(
          'GET',
          `/api/browser/session?botId=${bot.id}`,
        )
        expect(after.session).toBeNull()
      },
    )
  })

  test('while a human holds the lease, agent click and navigate are refused, screenshots serve, only the holder hands back', async () => {
    const backend = new FakeBackend()
    await withServer(
      { browserBackend: backend, features: { 'browser-driver': true } },
      async (server) => {
        const bot = await server.json<{ id: string }>('POST', '/api/bots', { name: 'Take-over bot' })
        await server.json('POST', '/api/browser/session', { botId: bot.id })
        const opened = backend.page.url

        await server.json('POST', '/api/browser/takeover/begin', {
          botId: bot.id,
          holder: { id: 'human_1', kind: 'user', label: 'This window' },
        })

        // Every agent mutation is refused at the lease, before classification:
        // a click, a navigation, and even a tier0 wait.
        for (const action of [
          { kind: 'click', ref: 'e1' },
          { kind: 'navigate', url: 'https://example.com/elsewhere' },
          { kind: 'wait', ms: 1 },
          { kind: 'type', ref: 'e2', text: 'hello' },
          { kind: 'press', key: 'Enter' },
          { kind: 'scroll', dy: 100 },
        ]) {
          const refused = await server.request('POST', '/api/browser/act', { botId: bot.id, action })
          expect(refused.status).toBe(409)
          const body = (await refused.json()) as { error: { code: string } }
          expect(body.error.code).toBe('browser_takeover_active')
        }
        // Nothing reached the page.
        expect(backend.page.clicked).toEqual([])
        expect(backend.page.scrolled).toEqual([])
        expect(backend.page.url).toBe(opened)

        // Re-opening with a URL must not navigate either: it returns the live view.
        const reopened = await server.json<{ url: string }>('POST', '/api/browser/session', {
          botId: bot.id,
          url: 'https://example.com/elsewhere',
        })
        expect(reopened.url).toBe(opened)
        expect(backend.page.url).toBe(opened)

        // Screenshots and live frames stay available while the human works.
        const shot = await server.request('GET', `/api/browser/screenshot?botId=${bot.id}`)
        expect(shot.status).toBe(200)
        expect(((await shot.json()) as { mimeType: string }).mimeType).toBe('image/png')

        // A different id cannot hand back, and the lease stays held.
        const wrongHolder = await server.request('POST', '/api/browser/takeover/end', {
          botId: bot.id,
          holder: { id: 'human_2', kind: 'user' },
        })
        expect(wrongHolder.status).toBe(409)
        expect(((await wrongHolder.json()) as { error: { code: string } }).error.code).toBe(
          'browser_takeover_not_held',
        )
        const stillHeld = await server.request('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'click', ref: 'e1' },
        })
        expect(stillHeld.status).toBe(409)

        // The holder hands back, then the same agent actions go through.
        await server.json('POST', '/api/browser/takeover/end', {
          botId: bot.id,
          holder: { id: 'human_1', kind: 'user' },
        })
        const clicked = await server.request('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'click', ref: 'e1' },
        })
        expect(clicked.status).toBe(200)
        expect(backend.page.clicked).toEqual(['e1'])
        const navigated = await server.json<{ session: { url: string } }>('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'navigate', url: 'https://example.com/elsewhere' },
        })
        expect(navigated.session.url).toBe('https://example.com/elsewhere')
      },
    )
  })

  test('the live view streams frames for the session', async () => {
    const backend = new FakeBackend()
    await withServer(
      { browserBackend: backend, features: { 'browser-driver': true } },
      async (server) => {
        const bot = await server.json<{ id: string }>('POST', '/api/bots', { name: 'Live bot' })
        await server.json('POST', '/api/browser/session', { botId: bot.id })

        const controller = new AbortController()
        const response = await fetch(`${server.url}/api/browser/live?botId=${bot.id}`, {
          headers: { authorization: `Bearer ${server.token}` },
          signal: controller.signal,
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toContain('text/event-stream')
        const reader = response.body?.getReader()
        expect(reader).toBeDefined()
        const decoder = new TextDecoder()
        const stream = { buffer: '' }
        try {
          const connected = await readUntil(
            reader as ReadableStreamDefaultReader<Uint8Array>,
            decoder,
            stream,
            ': connected',
          )
          expect(connected).toContain(': connected')

          await server.json('POST', '/api/browser/act', {
            botId: bot.id,
            action: { kind: 'scroll', dy: 20 },
          })
          const frame = await readUntil(
            reader as ReadableStreamDefaultReader<Uint8Array>,
            decoder,
            stream,
            'event: frame',
          )
          expect(frame).toContain('iVBORw0KGgo=')
        } finally {
          controller.abort()
        }
      },
    )
  })
})

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  state: { buffer: string },
  needle: string,
  timeoutMs = 5_000,
): Promise<string> {
  const readWithTimeout = (): Promise<ReadableStreamReadResult<Uint8Array>> =>
    Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${needle}`)), timeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  for (;;) {
    if (state.buffer.includes(needle)) return state.buffer
    const { value, done } = await readWithTimeout()
    if (done) break
    state.buffer += decoder.decode(value, { stream: true })
  }
  if (state.buffer.includes(needle)) return state.buffer
  throw new Error(`stream ended before ${needle}`)
}
