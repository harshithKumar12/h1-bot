import { ChromeLauncher, type BrowserLauncher } from './chrome.js'
import { CdpConnection } from './cdp.js'
import { BrowserError } from './errors.js'
import { CdpPage } from './page.js'
import type { BrowserBackend, BrowserBackendOpenOptions, BrowserBackendSession } from './backend.js'

export interface CdpBrowserBackendOptions {
  readonly launcher?: BrowserLauncher
  readonly connectTimeoutMs?: number
  readonly navigationTimeoutMs?: number
  readonly now?: () => number
}

/**
 * The real backend: launch a Chromium against a private profile, connect over
 * its loopback DevTools socket, and attach to one page. The socket is bound to
 * 127.0.0.1 and a random port that the browser reports in its own profile
 * directory; nothing is exposed to the network.
 */
export class CdpBrowserBackend implements BrowserBackend {
  private readonly launcher: BrowserLauncher
  private readonly connectTimeoutMs: number
  private readonly navigationTimeoutMs: number
  private readonly now: () => number

  constructor(options: CdpBrowserBackendOptions = {}) {
    this.launcher = options.launcher ?? new ChromeLauncher()
    this.connectTimeoutMs = options.connectTimeoutMs ?? 20_000
    this.navigationTimeoutMs = options.navigationTimeoutMs ?? 20_000
    this.now = options.now ?? Date.now
  }

  async open(options: BrowserBackendOpenOptions): Promise<BrowserBackendSession> {
    const browser = await this.launcher.launch({
      profileDir: options.profileDir,
      headless: options.headless,
      viewport: options.viewport,
      ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
    })
    let connection: CdpConnection
    try {
      connection = await CdpConnection.connect(browser.browserWebSocketUrl, {
        timeoutMs: this.connectTimeoutMs,
      })
    } catch (error) {
      await browser.kill()
      throw error
    }
    try {
      const target = await connection.send<{ targetId?: string }>('Target.createTarget', { url: 'about:blank' })
      if (typeof target.targetId !== 'string' || target.targetId === '') {
        throw new BrowserError('browser_launch_failed', 'The browser did not create a page')
      }
      const attached = await connection.send<{ sessionId?: string }>('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      })
      if (typeof attached.sessionId !== 'string' || attached.sessionId === '') {
        throw new BrowserError('browser_launch_failed', 'The browser did not attach to the page')
      }
      const page = new CdpPage({
        connection,
        sessionId: attached.sessionId,
        targetId: target.targetId,
        browser,
        viewport: options.viewport,
        navigationTimeoutMs: this.navigationTimeoutMs,
        now: this.now,
      })
      await page.init()
      return { processId: browser.pid, page }
    } catch (error) {
      connection.close()
      await browser.kill()
      throw error
    }
  }
}
