/**
 * Captures the landing page at the widths named in docs/design.md §9 and prints
 * the measurements those checks depend on (no horizontal scroll, CTAs above the
 * fold at 1440x900, one h1, landmarks present).
 *
 * Run after a build: `bun run build && bun run screenshots`.
 * The images land in `screenshots/`, which is git-ignored: they are a review aid,
 * not a product asset.
 */
import { createServer, type Server } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const OUT = join(ROOT, 'screenshots')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

interface ViewportCheck {
  readonly label: string
  readonly width: number
  readonly height: number
  readonly route: string
}

const VIEWPORTS: readonly ViewportCheck[] = [
  { label: 'home-1440', width: 1440, height: 900, route: '/' },
  { label: 'home-1024', width: 1024, height: 800, route: '/' },
  { label: 'home-768', width: 768, height: 1024, route: '/' },
  { label: 'home-390', width: 390, height: 844, route: '/' },
  { label: 'pricing-1440', width: 1440, height: 900, route: '/pricing' },
  { label: 'download-1440', width: 1440, height: 900, route: '/download' },
]

/** Serves the static build. The site is hash-routed, so no rewrites are needed. */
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

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (typeof address === 'string' || address === null) {
        reject(new Error('Could not bind a review server'))
        return
      }
      resolve({ server, origin: `http://127.0.0.1:${address.port}` })
    })
  })
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true })
  const { server, origin } = await serve()
  const browser = await chromium.launch()
  const results: Record<string, unknown>[] = []

  try {
    for (const view of VIEWPORTS) {
      const page = await browser.newPage({
        viewport: { width: view.width, height: view.height },
        deviceScaleFactor: 1,
      })
      await page.goto(`${origin}/#${view.route}`, { waitUntil: 'load' })
      // The load sequence is 500ms plus stagger; wait it out before capturing.
      await page.waitForTimeout(1400)
      await page.evaluate(() => document.fonts.ready)

      const metrics = await page.evaluate(() => {
        const cta = document.querySelector('a[href="#/signup"]')
        const rect = cta?.getBoundingClientRect()
        const strip = document.querySelector('.hero__strip .feature-strip')
        const stripRect = strip?.getBoundingClientRect()
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          h1Count: document.querySelectorAll('h1').length,
          landmarks: {
            header: document.querySelectorAll('header').length,
            nav: document.querySelectorAll('nav').length,
            main: document.querySelectorAll('main').length,
            footer: document.querySelectorAll('footer').length,
          },
          cta: rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom) } : null,
          stripBottom: stripRect ? Math.round(stripRect.bottom) : null,
        }
      })

      await page.screenshot({ path: join(OUT, `${view.label}.png`), fullPage: false })
      results.push({ ...view, ...metrics })
      await page.close()
    }
  } finally {
    await browser.close()
    server.close()
  }

  for (const result of results) {
    console.log(JSON.stringify(result))
  }

  const failures = results.filter((result) => {
    const record = result as {
      scrollWidth: number
      innerWidth: number
      h1Count: number
      cta: { top: number; bottom: number } | null
      height: number
      route: string
    }
    if (record.scrollWidth > record.innerWidth) return true
    if (record.h1Count !== 1) return true
    // The hero must fit one screen with its CTAs visible (design.md §9).
    if (record.route === '/' && record.cta === null) return true
    if (record.route === '/' && record.cta !== null && record.cta.bottom > record.height) return true
    return false
  })
  if (failures.length > 0) {
    console.error(`\n${failures.length} viewport(s) failed the layout checks.`)
    process.exitCode = 1
  }
}

await main()
