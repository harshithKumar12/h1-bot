import type { BrowserSnapshot, BrowserScreenshot } from '@h1bot/contracts'
import type { LaunchedBrowser } from './chrome.js'
import { CdpConnection } from './cdp.js'
import { BrowserError } from './errors.js'
import { SNAPSHOT_SCRIPT, parseSnapshot } from './snapshot.js'

export interface CdpPageOptions {
  readonly connection: CdpConnection
  readonly sessionId: string
  readonly targetId: string
  readonly browser: LaunchedBrowser
  readonly viewport: { readonly width: number; readonly height: number }
  readonly navigationTimeoutMs?: number
  readonly now?: () => number
}

interface Box {
  readonly x: number
  readonly y: number
}

interface EvaluateResult {
  readonly result?: { readonly value?: unknown }
  readonly exceptionDetails?: { readonly text?: string }
}

interface NavigateResult {
  readonly errorText?: string
}

const REF_PATTERN = /^e\d{1,4}$/
const KEY_PATTERN = /^[A-Za-z0-9+_.,:/ -]{1,20}$/

const KEY_TABLE: Readonly<Record<string, { readonly code: string; readonly vk: number; readonly text?: string }>> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  Space: { code: 'Space', vk: 32, text: ' ' },
}

/** One attached CDP page. All input is real browser input, not page script. */
export class CdpPage {
  private readonly connection: CdpConnection
  private readonly sessionId: string
  private readonly targetId: string
  private readonly browser: LaunchedBrowser
  private readonly viewport: { readonly width: number; readonly height: number }
  private readonly navigationTimeoutMs: number
  private readonly now: () => number
  private closed = false

  constructor(options: CdpPageOptions) {
    this.connection = options.connection
    this.sessionId = options.sessionId
    this.targetId = options.targetId
    this.browser = options.browser
    this.viewport = options.viewport
    this.navigationTimeoutMs = options.navigationTimeoutMs ?? 20_000
    this.now = options.now ?? Date.now
  }

  async init(): Promise<void> {
    await this.connection.send('Page.enable', {}, this.sessionId)
    await this.connection.send('Runtime.enable', {}, this.sessionId)
    await this.connection.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: this.viewport.width,
        height: this.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      },
      this.sessionId,
    )
  }

  async navigate(url: string): Promise<void> {
    const loaded = this.connection
      .waitForEvent('Page.loadEventFired', { sessionId: this.sessionId, timeoutMs: this.navigationTimeoutMs })
      .catch(() => undefined)
    const result = await this.connection.send<NavigateResult>('Page.navigate', { url }, this.sessionId)
    if (typeof result.errorText === 'string' && result.errorText !== '') {
      await loaded
      throw new BrowserError('browser_cdp_error', `The page could not be opened (${result.errorText})`)
    }
    await loaded
    await this.waitForReady()
  }

  async snapshot(sessionId: string, at: number): Promise<BrowserSnapshot> {
    const raw = await this.evaluate<unknown>(SNAPSHOT_SCRIPT)
    return parseSnapshot(raw, sessionId, at)
  }

  async click(ref: string): Promise<void> {
    const box = await this.evaluate<Box | null>(`
      (() => {
        const el = document.querySelector('[data-h1bot-ref="${requireRef(ref)}"]')
        if (!el) return null
        el.scrollIntoView({ block: 'center', inline: 'center' })
        const rect = el.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })()
    `)
    if (box === null || !Number.isFinite(box.x) || !Number.isFinite(box.y)) {
      throw new BrowserError('browser_element_missing', 'That element is no longer on the page')
    }
    const point = { x: Math.round(box.x), y: Math.round(box.y), button: 'left', clickCount: 1 }
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y }, this.sessionId)
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point }, this.sessionId)
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point }, this.sessionId)
  }

  async type(ref: string, text: string): Promise<void> {
    const focused = await this.evaluate<boolean>(`
      (() => {
        const el = document.querySelector('[data-h1bot-ref="${requireRef(ref)}"]')
        if (!el) return false
        el.focus()
        return true
      })()
    `)
    if (focused !== true) {
      throw new BrowserError('browser_element_missing', 'That field is no longer on the page')
    }
    await this.connection.send('Input.insertText', { text }, this.sessionId)
  }

  async press(key: string): Promise<void> {
    if (!KEY_PATTERN.test(key)) {
      throw new BrowserError('browser_script_refused', 'That key is not part of the supported vocabulary')
    }
    const known = KEY_TABLE[key]
    const stroke =
      known ??
      (key.length === 1
        ? {
            code: /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/.test(key) ? `Digit${key}` : key,
            vk: key.toUpperCase().charCodeAt(0),
            text: key,
          }
        : null)
    if (stroke === null) {
      throw new BrowserError('browser_script_refused', 'That key is not part of the supported vocabulary')
    }
    await this.connection.send(
      'Input.dispatchKeyEvent',
      {
        type: stroke.text === undefined ? 'rawKeyDown' : 'keyDown',
        key,
        code: stroke.code,
        windowsVirtualKeyCode: stroke.vk,
        ...(stroke.text === undefined ? {} : { text: stroke.text }),
      },
      this.sessionId,
    )
    await this.connection.send(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key, code: stroke.code, windowsVirtualKeyCode: stroke.vk },
      this.sessionId,
    )
  }

  async scroll(dy: number): Promise<void> {
    await this.connection.send(
      'Input.dispatchMouseEvent',
      {
        type: 'mouseWheel',
        x: Math.round(this.viewport.width / 2),
        y: Math.round(this.viewport.height / 2),
        deltaX: 0,
        deltaY: dy,
      },
      this.sessionId,
    )
  }

  async screenshot(sessionId: string, at: number): Promise<BrowserScreenshot> {
    const result = await this.connection.send<{ data?: string }>(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: false },
      this.sessionId,
    )
    const data = typeof result.data === 'string' ? result.data : ''
    if (data === '') throw new BrowserError('browser_screenshot_failed', 'The browser returned no image')
    return {
      sessionId,
      mimeType: 'image/png',
      data,
      byteLength: Math.floor((data.length * 3) / 4),
      at: at === 0 ? this.now() : at,
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.connection.send('Target.closeTarget', { targetId: this.targetId })
    } catch {
      // The target may already be gone.
    }
    this.connection.close()
    await this.browser.kill()
  }

  private async waitForReady(): Promise<void> {
    const deadline = this.now() + 5_000
    for (;;) {
      try {
        const state = await this.evaluate<string>('document.readyState')
        if (state === 'complete' || state === 'interactive') return
      } catch {
        return
      }
      if (this.now() > deadline) return
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50)
        if (typeof timer.unref === 'function') timer.unref()
      })
    }
  }

  private async evaluate<T>(expression: string): Promise<T> {
    const result = await this.connection.send<EvaluateResult>(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      this.sessionId,
    )
    if (result.exceptionDetails !== undefined) {
      throw new BrowserError('browser_cdp_error', 'The page rejected the snapshot script')
    }
    return result.result?.value as T
  }
}

function requireRef(ref: string): string {
  if (!REF_PATTERN.test(ref)) {
    throw new BrowserError('browser_element_missing', 'That element reference is not valid')
  }
  return ref
}
