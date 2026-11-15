import { afterAll, describe, expect, test } from 'bun:test'
import { InMemoryPermission } from '@h1bot/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserAutomationEngine } from '../../src/browser/engine.js'
import { findBrowserExecutables } from '../../src/browser/chrome.js'

/**
 * Opt-in against a real browser: `H1BOT_BROWSER_E2E=1 bun test test/browser`.
 *
 * The fixture is a local page served on 127.0.0.1; nothing here reaches the
 * network. The profile is a throwaway directory, so the run never touches the
 * user's own browser profile.
 */
const enabled = process.env.H1BOT_BROWSER_E2E === '1'
const executable = findBrowserExecutables()[0]
const suite = !enabled || executable === undefined ? describe.skip : describe

const roots: string[] = []
afterAll(async () => {
  for (const root of roots.splice(0)) {
    // Chrome's helper processes can hold a profile file for a moment after exit.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(root, { recursive: true, force: true })
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }
})

const FIXTURE = `<!doctype html>
<html>
  <head><title>Browser fixture</title></head>
  <body>
    <h1>Browser fixture</h1>
    <label for="name">Your name</label>
    <input id="name" aria-label="Your name" />
    <button id="greet" onclick="document.getElementById('out').textContent = 'Hello ' + document.getElementById('name').value">Greet</button>
    <p id="out">Nothing yet</p>
    <input type="password" aria-label="Password" />
    <a href="/second">Second page</a>
  </body>
</html>`

async function startFixture(): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/second') {
      response.end('<!doctype html><html><head><title>Second page</title></head><body><h1>Second page</h1></body></html>')
      return
    }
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

suite('browser end to end (real Chromium)', () => {
  test(
    'drives a local page: snapshot, type, click, screenshot, take-over, navigate',
    async () => {
      const fixture = await startFixture()
      const root = mkdtempSync(join(tmpdir(), 'h1bot-browser-e2e-'))
      roots.push(root)
      const engine = new BrowserAutomationEngine({
        botId: 'bot_e2e',
        taskId: 'task_e2e',
        workspaceDir: root,
        permissionLevel: 'workspace_write',
        profileRoot: join(root, 'profiles'),
        permission: new InMemoryPermission({ autoDecide: () => 'approved' }),
        allowedHosts: ['127.0.0.1'],
        headless: true,
        settleMs: 100,
        frameIntervalMs: 60_000,
        executablePath: executable?.path,
      })
      try {
        const first = await engine.open({ url: fixture.url })
        const sessionId = first.sessionId
        expect(first.title).toBe('Browser fixture')
        expect(first.url).toBe(`${fixture.url}/`)
        expect(first.text).toContain('Browser fixture')

        const name = first.elements.find((element) => element.name === 'Your name')
        expect(name).toBeDefined()
        const typed = await engine.act(sessionId, { kind: 'type', ref: name?.ref ?? '', text: 'Ada' })
        const greet = typed.elements.find((element) => element.name === 'Greet')
        expect(greet).toBeDefined()
        const afterClick = await engine.act(sessionId, { kind: 'click', ref: greet?.ref ?? '' })
        expect(afterClick.text).toContain('Hello Ada')

        const shot = await engine.screenshot(sessionId)
        expect(shot.mimeType).toBe('image/png')
        expect(shot.byteLength).toBeGreaterThan(1_000)

        engine.beginTakeover({ id: 'user_e2e', kind: 'user' })
        await expect(engine.act(sessionId, { kind: 'scroll', dy: 100 })).rejects.toMatchObject({
          code: 'browser_takeover_active',
        })
        await expect(engine.screenshot(sessionId)).resolves.toMatchObject({ mimeType: 'image/png' })
        engine.endTakeover({ id: 'user_e2e', kind: 'user' })

        const second = await engine.act(sessionId, { kind: 'navigate', url: `${fixture.url}/second` })
        expect(second.title).toBe('Second page')
        expect(second.text).toContain('Second page')
      } finally {
        await engine.closeAll()
        await fixture.close()
      }
    },
    120_000,
  )
})
