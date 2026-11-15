/**
 * Browser tab screenshots (FB7), captured from the real renderer.
 *
 * This is evidence, not a test. It boots the real `packages/runtime-server`
 * loopback API with the `browser-driver` flag on, serves the built desktop
 * renderer (`apps/desktop/dist/renderer`) from it, and drives a real Chromium
 * over CDP with the same `__H1BOT_LOCAL_SERVER__` the desktop shell injects.
 * The bot's own browser session is a second real Chromium profile, started by
 * the server, so the live view is a screenshot of a real page.
 *
 * Output, in `docs/qa/screens/browser/`:
 *
 *   no-session.png            the tab with the flag on and no session
 *   live-view.png             frames streaming from the bot's browser
 *   takeover-active.png       the lease held by this window
 *   blocked-action-409.png    the server's real 409 for an agent click
 *   blocked-action-409.json   the same body, saved as text
 *
 * Run from the repo root once `apps/desktop` has been built:
 *
 *   bun docs/qa/browser-shots.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CdpConnection, ChromeLauncher } from '../../packages/automation/src/index.js'
import { SECRET_KEYS } from '../../packages/contracts/src/index.js'
import { createTestServer } from '../../packages/runtime-server/test/helpers.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const rendererDir = join(root, 'apps', 'desktop', 'dist', 'renderer')
const outDir = join(here, 'screens', 'browser')

const FIXTURE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>H1bot docs — Getting started</title>
    <style>
      body { margin: 0; font: 16px/1.6 system-ui, sans-serif; background: #fbfaf7; color: #1d1c1a; }
      main { max-width: 720px; margin: 0 auto; padding: 48px 32px; }
      h1 { font-size: 32px; margin: 0 0 8px; }
      p.lede { color: #5a5852; margin: 0 0 24px; }
      li { margin: 6px 0; }
      code { background: #efeee9; padding: 1px 5px; border-radius: 4px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Getting started</h1>
      <p class="lede">A page inside the bot's own browser profile.</p>
      <ul>
        <li>Its own cookies, logins and storage — never yours.</li>
        <li>Live frames while you watch the panel.</li>
        <li>Take-over hands the window to you and pauses the bot.</li>
      </ul>
      <p>Run <code>h1bot docs</code> to read more.</p>
    </main>
  </body>
</html>`

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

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

const STEP = { count: 0 }
function step(message: string): void {
  STEP.count += 1
  console.log(`[${STEP.count}] ${message}`)
}

interface Page {
  readonly targetId: string
  readonly sessionId: string
}

async function run(): Promise<void> {
  mkdirSync(outDir, { recursive: true })
  const fixture = await startFixture()
  const server = await createTestServer({
    features: { 'browser-driver': true },
    rendererDir,
    keepDataDir: true,
  })
  const profileDir = mkdtempSync(join(tmpdir(), 'h1bot-shots-'))
  const launcher = new ChromeLauncher()
  const browser = await launcher.launch({
    profileDir,
    headless: true,
    viewport: { width: 1440, height: 900 },
  })
  const connection = await CdpConnection.connect(browser.browserWebSocketUrl, { timeoutMs: 20_000 })

  const api = async (method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${server.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${server.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  const openPage = async (): Promise<Page> => {
    const target = await connection.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
    const attached = await connection.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    })
    await connection.send('Page.enable', {}, attached.sessionId)
    await connection.send('Runtime.enable', {}, attached.sessionId)
    await connection.send('Network.enable', {}, attached.sessionId)
    // Chromium omits `Origin` on same-origin GET, and the local API guard needs
    // it whenever `Sec-Fetch-Site` is present. The packaged shell restates the
    // origin at the network layer for local-server URLs
    // (docs/release/RELEASE.md, "Same-origin UI"); the harness does the same.
    await connection.send(
      'Network.setExtraHTTPHeaders',
      { headers: { origin: server.url } },
      attached.sessionId,
    )
    await connection.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      attached.sessionId,
    )
    return { targetId: target.targetId, sessionId: attached.sessionId }
  }

  const evaluate = async <T>(page: Page, expression: string): Promise<T> => {
    const result = await connection.send<{
      result?: { value?: unknown }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page.sessionId)
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `page script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'unknown'}`,
      )
    }
    return result.result?.value as T
  }

  const waitFor = async (page: Page, expression: string, label: string, timeoutMs = 20_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (await evaluate<boolean>(page, expression)) return
      if (Date.now() > deadline) {
        const seen = await evaluate<string>(page, `document.body ? document.body.innerText.slice(0, 600) : '(no body)'`)
        throw new Error(`timed out waiting for ${label}; page says: ${seen}`)
      }
      await delay(150)
    }
  }

  const clickText = async (page: Page, selector: string, text: string): Promise<void> => {
    const clicked = await evaluate<boolean>(
      page,
      `(() => {
        const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})]
        const node = nodes.find((item) => (item.textContent ?? '').trim().includes(${JSON.stringify(text)}))
        if (node === undefined) return false
        node.click()
        return true
      })()`,
    )
    if (!clicked) throw new Error(`no ${selector} containing "${text}"`)
  }

  const panelText = async (page: Page): Promise<string> => {
    const text = await evaluate<string>(
      page,
      `(document.querySelector('aside[aria-label="Work panel"]')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300)`,
    )
    return `panel: ${text}`
  }

  const screenshot = async (page: Page, name: string, minBytes = 20_000): Promise<void> => {
    const result = await connection.send<{ data: string }>(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: false },
      page.sessionId,
    )
    const bytes = Buffer.from(result.data, 'base64')
    // A blank window compresses to a few kilobytes; these captures are the app.
    if (bytes.byteLength < minBytes) throw new Error(`${name} looks blank (${bytes.byteLength} bytes)`)
    writeFileSync(join(outDir, name), bytes)
    console.log(`      wrote ${name} (${bytes.byteLength} bytes)`)
  }

  try {
    step('create two bots through the real API')
    const atlas = await (
      await api('POST', '/api/bots', { name: 'Atlas' })
    ).json() as { id: string }
    await api('POST', '/api/bots', { name: 'Beacon' })
    // The launch gate opens the workspace only for a paired computer; the
    // credential itself is never part of any screenshot.
    await server.secrets.set(SECRET_KEYS.deviceToken, 'device_credential_for_screenshots_0123456789')

    step('open the renderer with the injected loopback target')
    const app = await openPage()
    await connection.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: `window.__H1BOT_LOCAL_SERVER__ = ${JSON.stringify({ url: server.url, token: server.token })}` },
      app.sessionId,
    )
    await connection.send('Page.navigate', { url: `${server.url}/` }, app.sessionId)
    await delay(1_500)
    const probe = await evaluate<unknown>(app, `(async () => {
      try {
        const response = await fetch('/api/bootstrap', {
          headers: { authorization: 'Bearer ' + window.__H1BOT_LOCAL_SERVER__.token, accept: 'application/json' },
          credentials: 'omit',
          cache: 'no-store'
        })
        return { status: response.status, body: (await response.text()).slice(0, 300) }
      } catch (error) {
        return { failed: String(error) }
      }
    })()`)
    console.log('      probe:', JSON.stringify(probe))
    await waitFor(app, `document.querySelector('[aria-label="Bots"]') !== null`, 'the bots rail')
    // A blocking ServiceErrorPage means the injected target was rejected.
    const blocked = await evaluate<boolean>(app, `document.body.innerText.includes('Retry') && document.body.innerText.includes('service')`)
    if (blocked) throw new Error('the renderer booted into the service error page')

    step('select the bot and open the Browser tab')
    await clickText(app, 'aside[aria-label="Bots"] button', 'Atlas')
    const panelOpen = await evaluate<boolean>(app, `document.querySelector('aside[aria-label="Work panel"]') !== null`)
    if (!panelOpen) {
      await evaluate<boolean>(app, `(() => {
        const button = document.querySelector('[aria-label="Show work panel"]')
        if (button === null) return false
        button.click()
        return true
      })()`)
    }
    await waitFor(app, `document.querySelector('aside[aria-label="Work panel"]') !== null`, 'the work panel')
    await clickText(app, 'aside[aria-label="Work panel"] [role="tab"]', 'Browser')

    step('state 1: no session')
    await waitFor(app, `document.body.innerText.includes('Open browser')`, 'the empty Browser tab')
    console.log(`      ${await panelText(app)}`)
    await screenshot(app, 'no-session.png')

    step('state 2: open a real session at the fixture page')
    const opened = await api('POST', '/api/browser/session', { botId: atlas.id, url: fixture.url })
    if (!opened.ok) throw new Error(`opening the browser failed: ${opened.status} ${await opened.text()}`)
    // Remount the panel so it reads the new session and subscribes to frames.
    await clickText(app, 'aside[aria-label="Work panel"] [role="tab"]', 'Automation')
    await clickText(app, 'aside[aria-label="Work panel"] [role="tab"]', 'Browser')
    await waitFor(app, `document.querySelector('img.browser-view__frame') !== null`, 'the first live frame', 30_000)
    await waitFor(
      app,
      `(document.querySelector('img.browser-view__frame')?.getAttribute('src') ?? '').startsWith('data:image/png;base64,iVBOR') &&
       (document.querySelector('img.browser-view__frame')?.getAttribute('src') ?? '').length > 20000`,
      'a real PNG frame',
    )
    await delay(2_500)
    console.log(`      ${await panelText(app)}`)
    await screenshot(app, 'live-view.png')

    step('state 3: take over from the panel')
    await clickText(app, 'aside[aria-label="Work panel"] button', 'Take over')
    await waitFor(app, `document.querySelector('[aria-label="Take-over active"]') !== null`, 'the take-over banner')
    const status = await (await api('GET', `/api/browser/session?botId=${atlas.id}`)).json() as {
      session: { takeover: { holder: { id: string } } | null }
    }
    if (status.session?.takeover === null) throw new Error('the lease was not held after Take over')
    await delay(400)
    console.log(`      ${await panelText(app)}`)
    await screenshot(app, 'takeover-active.png')

    step('state 4: the agent action the lease refuses')
    const refused = await api('POST', '/api/browser/act', {
      botId: atlas.id,
      action: { kind: 'click', ref: 'e1' },
    })
    const refusedText = JSON.stringify(await refused.json(), null, 2)
    if (refused.status !== 409 || !refusedText.includes('browser_takeover_active')) {
      throw new Error(`expected a 409 browser_takeover_active, got ${refused.status} ${refusedText}`)
    }
    writeFileSync(join(outDir, 'blocked-action-409.json'), `${refusedText}\n`)

    // The app has no surface that runs an agent action (the human takes over in
    // the real window), so capture the refusal where it happens: a second tab on
    // the same origin that POSTs the same action and renders the live answer.
    const evidence = await openPage()
    await connection.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__H1BOT_LOCAL_SERVER__ = ${JSON.stringify({ url: server.url, token: server.token })}`,
    }, evidence.sessionId)
    await connection.send('Page.navigate', { url: `${server.url}/` }, evidence.sessionId)
    await waitFor(evidence, `document.querySelector('[aria-label="Bots"]') !== null`, 'the evidence tab')
    await evaluate(evidence, `(async () => {
      const response = await fetch('/api/browser/act', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + window.__H1BOT_LOCAL_SERVER__.token, 'content-type': 'application/json' },
        body: JSON.stringify({ botId: ${JSON.stringify(atlas.id)}, action: { kind: 'click', ref: 'e1' } })
      })
      const body = await response.json()
      document.documentElement.innerHTML = '<head><title>409 browser_takeover_active</title></head><body></body>'
      const pre = document.createElement('pre')
      pre.style.cssText = 'margin:0;padding:32px;font:14px/1.6 ui-monospace,monospace;background:#fbfaf7;color:#1d1c1a'
      pre.textContent = 'POST /api/browser/act  ->  ' + response.status + '\\n\\n' + JSON.stringify(body, null, 2)
      document.body.appendChild(pre)
      return true
    })()`)
    await delay(300)
    console.log(`      evidence tab shows: ${await evaluate<string>(evidence, `document.body.innerText.slice(0, 120).replace(/\\s+/g, ' ')`)}`)
    await screenshot(evidence, 'blocked-action-409.png', 5_000)

    step('hand back and leave the session running')
    await api('POST', '/api/browser/takeover/end', { botId: atlas.id, holder: { id: 'local-user', kind: 'user' } })
    console.log(`\nscreenshots in ${outDir}`)
  } finally {
    await server.close().catch(() => undefined)
    await fixture.close().catch(() => undefined)
    connection.close()
    await browser.kill().catch(() => undefined)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(profileDir, { recursive: true, force: true })
        rmSync(server.dir, { recursive: true, force: true })
        break
      } catch {
        await delay(250)
      }
    }
  }
}

await run()
