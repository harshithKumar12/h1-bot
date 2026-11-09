/**
 * QA screenshots for the leftover checklist items (L1).
 *
 * Captures every website page and its signed-out / signed-in / error states,
 * then every desktop state exposed by `?preview=` (sign-in states, device,
 * empty, trial, limited, expired, offline). Nothing here is a product asset:
 * the images are review evidence, committed under `docs/qa/screens`.
 *
 * Usage (from the repo root):
 *   bun run --filter @h1bot/web build
 *   bun run --filter @h1bot/web qa:screens
 *
 * The website runs as the built static bundle against its in-memory mock control
 * plane (no `VITE_API_BASE_URL`), so the run is deterministic. The desktop part
 * starts the renderer's Vite dev server, because `?preview=` is dev-only.
 */
import { createServer, type Server } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'

const WEB_ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'))
const REPO_ROOT = resolve(join(WEB_ROOT, '..', '..'))
const DIST = join(WEB_ROOT, 'dist')
const OUT = join(REPO_ROOT, 'docs', 'qa', 'screens')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

interface Capture {
  readonly name: string
  /** Hash route, without the leading `#`. */
  readonly route: string
  /** What to do once the page has rendered, before the shot. */
  readonly act?: (page: Page) => Promise<void>
  readonly width?: number
  readonly height?: number
}

const PUBLIC_CAPTURES: readonly Capture[] = [
  { name: 'web-home', route: '/' },
  { name: 'web-home-mobile', route: '/', width: 390, height: 844 },
  { name: 'web-product', route: '/product' },
  { name: 'web-how-it-works', route: '/how-it-works' },
  { name: 'web-pricing', route: '/pricing' },
  { name: 'web-download', route: '/download' },
  { name: 'web-downloaded', route: '/downloaded' },
  { name: 'web-docs', route: '/docs' },
  { name: 'web-signup', route: '/signup' },
  { name: 'web-signin', route: '/signin' },
  { name: 'web-account-signed-out', route: '/account' },
  { name: 'web-billing-signed-out', route: '/billing' },
  { name: 'web-change-plan-signed-out', route: '/billing/change-plan' },
  { name: 'web-device-signed-out', route: '/device' },
  { name: 'web-not-found', route: '/no-such-page' },
  {
    name: 'web-signup-error',
    route: '/signup',
    async act(page) {
      await page.getByLabel('Email').fill('not-an-email')
      await page.getByLabel('Password').fill('short')
      await page.getByRole('button', { name: /create account/i }).click()
      await page.getByText('Enter a valid email address.').waitFor()
    },
  },
  {
    name: 'web-signin-error',
    route: '/signin',
    async act(page) {
      await page.getByLabel('Email').fill('nobody@example.com')
      await page.getByLabel('Password').fill('wrong-password')
      await page.getByRole('button', { name: /^sign in$/i }).click()
      await page.getByRole('alert').waitFor()
    },
  },
  {
    name: 'web-device-code-signed-out',
    route: '/device/ABCD-2345',
  },
]

/** Runs after a sign-up so the signed-in pages render with a live session. */
const SIGNED_IN_CAPTURES: readonly Capture[] = [
  { name: 'web-account-trial', route: '/account' },
  { name: 'web-billing-trial', route: '/billing' },
  { name: 'web-change-plan', route: '/billing/change-plan' },
  {
    name: 'web-change-plan-portal',
    route: '/billing/change-plan',
    async act(page) {
      await page.getByRole('button', { name: /open billing portal/i }).click()
      await page.getByText(/portal is simulated/i).waitFor()
    },
  },
  {
    name: 'web-device-code-minted',
    route: '/device',
    async act(page) {
      // The signed-in page mints a one-time code with POST /devices/pairing-codes.
      await page.locator('.code-display').waitFor()
      await page.waitForTimeout(400)
    },
  },
  {
    name: 'web-device-code-supplied',
    route: '/device/ABCD-2345',
    async act(page) {
      await page.getByRole('heading', { name: 'Approve this computer' }).waitFor()
    },
  },
]

const DESKTOP_STATES: readonly string[] = [
  'signin:idle',
  'signin:waiting_for_browser',
  'signin:email_unverified',
  'signin:pairing',
  'signin:success',
  'signin:browser_failed',
  'signin:timed_out',
  'signin:device_limit',
  'signin:trial_unavailable',
  'signin:offline',
  'device',
  'empty',
  'workspace',
  'trial',
  'trial-ended',
  'free',
  'limited',
  'expired',
  'offline',
  'lease-expired',
  'approval',
]

function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const requested = url.pathname === '/' ? '/index.html' : url.pathname
    const file = normalize(join(DIST, requested))

    if (!file.startsWith(DIST)) {
      response.writeHead(403).end()
      return
    }

    readFile(file)
      .then((body) => {
        response.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
        response.end(body)
      })
      .catch(() => {
        response.writeHead(404).end('Not found')
      })
  })

  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (typeof address === 'string' || address === null) {
        reject(new Error('Could not bind the review server'))
        return
      }
      resolvePromise({ server, origin: `http://127.0.0.1:${address.port}` })
    })
  })
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(900)
  await page.evaluate(() => document.fonts.ready)
}

async function captureWeb(origin: string, capture: Capture): Promise<void> {
  const width = capture.width ?? 1440
  const height = capture.height ?? 900
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  try {
    await page.goto(`${origin}/#${capture.route}`, { waitUntil: 'load' })
    await settle(page)
    if (capture.act) await capture.act(page)
    await settle(page)
    await page.screenshot({ path: join(OUT, `${capture.name}.png`), fullPage: true })
    console.log(`web   ${capture.name}`)
  } finally {
    await page.close()
    await browser.close()
  }
}

/** One tab keeps `sessionStorage`, so the signed-in pages share a live session. */
async function captureSignedIn(origin: string): Promise<void> {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  try {
    await page.goto(`${origin}/#/signup`, { waitUntil: 'load' })
    await settle(page)
    await page.getByLabel('Email').fill(`qa-${Date.now()}@example.com`)
    await page.getByLabel('Password').fill('correct horse battery')
    await page.getByRole('button', { name: /create account/i }).click()
    await page.waitForURL(/#\/account$/)
    await settle(page)

    for (const capture of SIGNED_IN_CAPTURES) {
      // Same document: a hash change keeps the in-memory mock and the session.
      await page.evaluate((route) => {
        window.location.hash = `#${route}`
      }, capture.route)
      await settle(page)
      if (capture.act) await capture.act(page)
      await settle(page)
      await page.screenshot({ path: join(OUT, `${capture.name}.png`), fullPage: true })
      console.log(`web   ${capture.name}`)
    }
  } finally {
    await page.close()
    await browser.close()
  }
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`The desktop dev server did not start at ${url}`)
}

function startDesktopDevServer(): ChildProcess {
  return spawn('bunx', ['vite', '--host', '127.0.0.1', '--port', '5273', '--strictPort'], {
    cwd: join(REPO_ROOT, 'apps', 'desktop'),
    shell: true,
    stdio: 'ignore',
    env: { ...process.env, BROWSER: 'none' },
  })
}

/** `child.kill()` leaves the Vite grandchild alive on Windows; kill the tree. */
function stopProcess(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  child.kill()
}

async function captureDesktop(): Promise<void> {
  const origin = 'http://127.0.0.1:5273'
  const child = startDesktopDevServer()
  try {
    await waitForServer(origin, 120_000)
    const browser = await chromium.launch()
    try {
      for (const state of DESKTOP_STATES) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
        try {
          await page.goto(`${origin}/?preview=${state}`, { waitUntil: 'load' })
          await settle(page)
          const name = `desktop-${state.replace(/:/g, '-')}`
          await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false })
          console.log(`desk  ${name}`)
        } finally {
          await page.close()
        }
      }
    } finally {
      await browser.close()
    }
  } finally {
    stopProcess(child)
  }
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true })
  const { server, origin } = await serve()
  try {
    for (const capture of PUBLIC_CAPTURES) await captureWeb(origin, capture)
    await captureSignedIn(origin)
  } finally {
    server.close()
  }
  await captureDesktop()
  console.log(`\nScreens written to ${OUT}`)
}

await main()
