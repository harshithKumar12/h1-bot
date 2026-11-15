import type { BrowserSnapshot, BrowserScreenshot } from '@h1bot/contracts'

/**
 * The seam between the session/engine and the actual browser (X4).
 *
 * The engine never talks CDP directly: it drives this small page interface, so
 * the session, policy, take-over and live-view logic can be tested without
 * launching a browser, and a packaged Electron build can supply the same
 * interface over `webContents.debugger`.
 */

export interface BrowserBackendOpenOptions {
  readonly profileDir: string
  readonly headless: boolean
  readonly viewport: { readonly width: number; readonly height: number }
  readonly executablePath?: string
}

export interface BrowserPage {
  navigate(url: string): Promise<void>
  snapshot(sessionId: string, at: number): Promise<BrowserSnapshot>
  click(ref: string): Promise<void>
  type(ref: string, text: string): Promise<void>
  press(key: string): Promise<void>
  scroll(dy: number): Promise<void>
  screenshot(sessionId: string, at: number): Promise<BrowserScreenshot>
  /** Best effort: safe to call twice. */
  close(): Promise<void>
}

export interface BrowserBackendSession {
  readonly processId: number | null
  readonly page: BrowserPage
}

export interface BrowserBackend {
  open(options: BrowserBackendOpenOptions): Promise<BrowserBackendSession>
}
