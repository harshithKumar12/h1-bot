import { afterAll, describe, expect, test } from 'bun:test'
import { findBrowserExecutables } from '@h1bot/automation'
import { rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createTestServer, type TestServer } from './helpers.js'

/**
 * Opt-in against a real Chromium: `H1BOT_BROWSER_E2E=1 bun test test/browser-secret.test.ts`.
 *
 * Types a password-shaped value through the real action path, then proves it
 * never reaches a sink: the runtime's audit rows, the runtime event stream, the
 * Browser tab's SSE frames, or a server log line. Only the page itself and the
 * immediate action response may see the text — and the page deliberately does
 * not echo it.
 */
const enabled = process.env.H1BOT_BROWSER_E2E === '1'
const executable = findBrowserExecutables()[0]
const suite = !enabled || executable === undefined ? describe.skip : describe

const SECRET = 'pw-Zq7correct-horse9f2c'

const dirs: string[] = []
afterAll(async () => {
  for (const dir of dirs.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true })
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }
})

const FIXTURE = `<!doctype html>
<html>
  <head><title>Secret fixture</title></head>
  <body>
    <h1>Account form</h1>
    <form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Submitted'">
      <label for="name">Your name</label>
      <input id="name" aria-label="Your name" />
      <label for="password">Password</label>
      <input id="password" type="password" aria-label="Password" />
      <button id="next" type="button" style="display:none">Continue</button>
      <button id="submit" type="submit">Submit</button>
    </form>
    <p id="out">Waiting</p>
    <p id="digest">digest pending</p>
    <script>
      // A one-way digest of each field's value, so the test can prove the exact
      // bytes reached the page without the page ever echoing them.
      const digest = (value) => {
        let hash = 0
        for (let index = 0; index < value.length; index += 1) {
          hash = (hash * 31 + value.charCodeAt(index)) | 0
        }
        return (hash >>> 0).toString(16) + ':' + value.length
      }
      const render = () => {
        document.getElementById('digest').textContent =
          'name=' + digest(document.getElementById('name').value) +
          ' pass=' + digest(document.getElementById('password').value)
      }
      // Show a second control once something was typed, so the test can also
      // see that an ordinary field changed without reading its value.
      document.getElementById('name').addEventListener('input', () => {
        document.getElementById('next').style.display = 'inline-block'
      })
      document.getElementById('name').addEventListener('input', render)
      document.getElementById('password').addEventListener('input', render)
    </script>
  </body>
</html>`

async function startFixture(): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(FIXTURE)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fixture did not listen')
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      }),
  }
}

/** Read an SSE response into `state.text` until `signal` aborts. */
function pipe(url: string, token: string, signal: AbortSignal, sink: (chunk: string) => void): void {
  void (async () => {
    try {
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
        signal,
      })
      const reader = response.body?.getReader()
      if (reader === undefined) return
      const decoder = new TextDecoder()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        sink(decoder.decode(value, { stream: true }))
      }
    } catch {
      // Aborted at the end of the window, or the server closed the stream.
    }
  })()
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

/** The page-side digest, mirrored exactly (see the fixture's `digest`). */
function digestOf(value: string): string {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0
  }
  return `${(hash >>> 0).toString(16)}:${value.length}`
}

function framesFrom(text: string): Array<{ data: string }> {
  const frames: Array<{ data: string }> = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue
    try {
      const parsed = JSON.parse(line.slice(6)) as { data?: unknown }
      if (typeof parsed.data === 'string') frames.push({ data: parsed.data })
    } catch {
      // Not a frame payload.
    }
  }
  return frames
}

suite('browser action secrets (real Chromium)', () => {
  test(
    'typed text appears in no audit row, event, frame or log line',
    async () => {
      const logs: string[] = []
      const fixture = await startFixture()
      const server: TestServer = await createTestServer({
        features: { 'browser-driver': true },
        logger: (line) => logs.push(line),
        keepDataDir: true,
      })
      dirs.push(server.dir)
      const events = { text: '' }
      const frames = { text: '' }
      const stopEvents = new AbortController()
      const stopFrames = new AbortController()
      try {
        const bot = await server.json<{ id: string }>('POST', '/api/bots', { name: 'Secret bot' })
        const opened = await server.json<{
          snapshot: { elements: Array<{ ref: string; role: string; name?: string }> } | null
        }>('POST', '/api/browser/session', { botId: bot.id, url: fixture.url })
        const elements = opened.snapshot?.elements ?? []
        const nameRef = elements.find((element) => element.name === 'Your name')?.ref
        const passwordRef = elements.find((element) => element.role === 'password')?.ref
        expect(nameRef).toBeDefined()
        expect(passwordRef).toBeDefined()

        // A task gives the event stream durable history and the audit trail a
        // real row, so both "no secret" assertions run against live sinks.
        const task = await server.json<{ id: string }>('POST', '/api/tasks', {
          botId: bot.id,
          goal: 'Type the form',
        })
        await server.json('POST', `/api/tasks/${task.id}/start`)
        pipe(
          `${server.url}/api/events/stream?botId=${bot.id}`,
          server.token,
          stopEvents.signal,
          (chunk) => {
            events.text += chunk
          },
        )
        pipe(
          `${server.url}/api/browser/live?botId=${bot.id}`,
          server.token,
          stopFrames.signal,
          (chunk) => {
            frames.text += chunk
          },
        )
        await delay(250)

        // The ordinary field (tier2) and the password field (tier3).
        const typed = await server.json<{ snapshot: { elements: Array<{ name?: string }> } }>(
          'POST',
          '/api/browser/act',
          { botId: bot.id, action: { kind: 'type', ref: nameRef, text: SECRET } },
        )
        await server.json('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'type', ref: passwordRef, text: SECRET },
        })

        // The page received it: typing revealed the Continue control.
        expect(typed.snapshot.elements.some((element) => element.name === 'Continue')).toBe(true)

        // And the exact bytes landed in both fields: the page publishes a
        // one-way digest, the test computes the same digest from SECRET.
        const waited = await server.json<{ snapshot: { text: string } }>('POST', '/api/browser/act', {
          botId: bot.id,
          action: { kind: 'wait', ms: 20 },
        })
        const expected = `name=${digestOf(SECRET)} pass=${digestOf(SECRET)}`
        expect(waited.snapshot.text).toContain(expected)

        // Give the frame timer and any event forwarding a window to run.
        await delay(1_200)
        stopEvents.abort()
        stopFrames.abort()
        await delay(100)

        // 1. Audit rows in the runtime database.
        const rows = server.runtime.database.all<{ payload: string }>(
          'SELECT payload FROM audit_events',
        )
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.some((row) => row.payload.includes(SECRET))).toBe(false)

        // 2. Runtime event stream.
        expect(events.text).toContain('event: task.created')
        expect(events.text.includes(SECRET)).toBe(false)

        // 3. Browser live frames: the wire text and the decoded pixel bytes.
        expect(frames.text).toContain('event: frame')
        expect(frames.text.includes(SECRET)).toBe(false)
        const decoded = framesFrom(frames.text).map((frame) => Buffer.from(frame.data, 'base64'))
        expect(decoded.length).toBeGreaterThan(0)
        for (const bytes of decoded) {
          // A real PNG frame, not an error placeholder.
          expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
          expect(bytes.toString('utf8').includes(SECRET)).toBe(false)
        }

        // 4. Server log lines, including the policy-decision line for the action.
        expect(logs.join('\n')).toContain('browser agent type')
        expect(logs.some((line) => line.includes(SECRET))).toBe(false)

        // The immediate action response is page state, not a sink, but the
        // snapshot must not repeat the typed value either.
        expect(JSON.stringify(typed)).not.toContain(SECRET)
      } finally {
        stopEvents.abort()
        stopFrames.abort()
        await server.close()
        await fixture.close()
      }
    },
    120_000,
  )
})
