/**
 * Playwright is installed under `apps/web` (the site's screenshot round); the
 * repo root has no hoisted link, and its type re-export does not resolve from
 * here. QA therefore loads the installed copy at runtime and declares the small
 * surface the journey drives.
 */
import { createRequire } from 'node:module'

export interface QaLocator {
  fill(value: string): Promise<void>
  click(options?: { timeout?: number }): Promise<void>
  waitFor(options?: { timeout?: number }): Promise<void>
  getAttribute(name: string): Promise<string | null>
  textContent(): Promise<string | null>
  first(): QaLocator
}

export interface QaPage {
  goto(url: string, options?: { timeout?: number }): Promise<unknown>
  reload(options?: { timeout?: number }): Promise<unknown>
  url(): string
  evaluate<T>(fn: () => T): Promise<T>
  locator(selector: string): QaLocator
  getByRole(role: string, options?: { name?: string | RegExp }): QaLocator
  getByText(text: string | RegExp): QaLocator
  on(event: 'console', handler: (message: { type(): string; text(): string }) => void): void
  on(event: 'pageerror', handler: (error: Error) => void): void
  waitForURL(pattern: RegExp, options?: { timeout?: number }): Promise<void>
}

export interface QaBrowser {
  newPage(): Promise<QaPage>
  close(): Promise<void>
}

export interface QaChromium {
  launch(options?: { headless?: boolean }): Promise<QaBrowser>
}

const load = createRequire(import.meta.url)
const playwright = load('../../apps/web/node_modules/playwright/index.js') as { chromium: QaChromium }

export const chromium = playwright.chromium
