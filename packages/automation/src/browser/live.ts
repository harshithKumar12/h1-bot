import type { BrowserScreenshot } from '@h1bot/contracts'
import { BrowserError } from './errors.js'

/**
 * The live view (X4/FB7).
 *
 * Frames are screenshots of the bot's own isolated browser, captured only while
 * someone is watching. A frame is never written to disk and never stored in a
 * task event; the SSE response forwards it straight to the app. One timer per
 * session, started on the first subscriber and stopped on the last.
 */

export interface BrowserFrame {
  readonly sessionId: string
  readonly mimeType: 'image/png'
  /** Base64, no data-URL prefix. */
  readonly data: string
  readonly byteLength: number
  readonly url: string
  readonly title: string
  readonly at: number
}

export type BrowserFrameListener = (frame: BrowserFrame) => void

export interface BrowserLiveViewOptions {
  readonly capture: () => Promise<BrowserScreenshot>
  readonly describe: () => { readonly url: string; readonly title: string }
  readonly intervalMs?: number
  readonly now?: () => number
  /** Called when a background capture fails; a failed frame is simply skipped. */
  readonly onError?: (error: unknown) => void
}

const DEFAULT_INTERVAL_MS = 1_000

export class BrowserLiveView {
  private readonly options: BrowserLiveViewOptions
  private readonly listeners = new Set<BrowserFrameListener>()
  private readonly intervalMs: number
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  private capturing = false
  private closed = false

  constructor(options: BrowserLiveViewOptions) {
    this.options = options
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    this.now = options.now ?? Date.now
  }

  hasSubscribers(): boolean {
    return this.listeners.size > 0
  }

  subscribe(listener: BrowserFrameListener): () => void {
    if (this.closed) return () => undefined
    this.listeners.add(listener)
    this.startTimer()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stopTimer()
    }
  }

  /** Capture one frame now and hand it to every subscriber. */
  async captureFrame(): Promise<BrowserFrame> {
    if (this.closed) {
      throw new BrowserError('browser_not_running', 'The live view is closed')
    }
    const screenshot = await this.options.capture()
    const page = this.options.describe()
    const frame: BrowserFrame = {
      sessionId: screenshot.sessionId,
      mimeType: screenshot.mimeType,
      data: screenshot.data,
      byteLength: screenshot.byteLength,
      url: page.url,
      title: page.title,
      at: screenshot.at === 0 ? this.now() : screenshot.at,
    }
    for (const listener of this.listeners) {
      try {
        listener(frame)
      } catch (error) {
        this.options.onError?.(error)
      }
    }
    return frame
  }

  close(): void {
    this.closed = true
    this.stopTimer()
    this.listeners.clear()
  }

  private startTimer(): void {
    if (this.timer !== null || this.closed) return
    this.timer = setInterval(() => {
      if (this.capturing) return
      this.capturing = true
      void this.captureFrame()
        .catch((error: unknown) => this.options.onError?.(error))
        .finally(() => {
          this.capturing = false
        })
    }, this.intervalMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  private stopTimer(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
  }
}
