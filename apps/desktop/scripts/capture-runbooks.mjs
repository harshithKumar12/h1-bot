/**
 * Capture the RUNBOOK section screenshots (DESIGN(2).md §6).
 *
 * Run the renderer dev server with the flag on, then this script:
 *
 *   # in apps/desktop (PowerShell)
 *   $env:VITE_RUNBOOK_CATALOG='1'; bun run dev
 *   # from the repo root
 *   bun apps/desktop/scripts/capture-runbooks.mjs
 *
 * Playwright is installed under apps/web (the site's screenshot round); the repo
 * root has no hoisted copy, so this loads that one.
 */
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const outDir = resolve(repo, 'docs/qa/screens/runbooks')
const url = process.env.H1BOT_SCREENSHOT_URL ?? 'http://localhost:5273/?preview=workspace'

const require = createRequire(import.meta.url)
const { chromium } = require('../../web/node_modules/playwright')

async function waitForServer(page) {
  let last = null
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await page.goto(url, { timeout: 5000 })
      await page.waitForSelector('[data-runbook-section]', { timeout: 5000 })
      return
    } catch (error) {
      last = error
      await new Promise((done) => setTimeout(done, 500))
    }
  }
  throw last ?? new Error('Renderer dev server did not answer')
}

mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await waitForServer(page)

  const section = page.locator('[data-runbook-section]')
  await section.scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await page.screenshot({ path: resolve(outDir, 'runbooks-expanded.png') })

  await page.getByRole('button', { name: /Runbooks/ }).click()
  await page.waitForTimeout(150)
  await page.screenshot({ path: resolve(outDir, 'runbooks-collapsed.png') })

  await page.getByRole('button', { name: /Runbooks/ }).click()
  await page.getByRole('button', { name: /^Audit dependencies/ }).click()
  await page.waitForTimeout(150)
  await page.screenshot({ path: resolve(outDir, 'runbooks-audit-dependencies.png') })

  console.log(`screenshots written to ${outDir}`)
} finally {
  await browser.close()
}
