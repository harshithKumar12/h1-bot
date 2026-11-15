import { BrowserError } from './errors.js'

/**
 * A deliberately small Chrome DevTools Protocol client (X4).
 *
 * The driver only ever sends methods it has hard-coded itself; the single
 * script it evaluates is the fixed snapshot reader in `snapshot.ts`. There is
 * no `evaluate(script)` on this class, so a caller — or a model — cannot smuggle
 * arbitrary JavaScript into the page through the driver.
 */

export interface CdpEvent {
  readonly method: string
  readonly params: Record<string, unknown>
  readonly sessionId?: string
}

export type CdpEventListener = (event: CdpEvent) => void

export interface CdpTransport {
  send(message: string): void
  close(): void
  onMessage(handler: (message: string) => void): void
  onClose(handler: (reason: string) => void): void
}

export interface CdpConnectOptions {
  readonly timeoutMs?: number
  /** Injected transport for tests; defaults to the platform WebSocket. */
  readonly transport?: (url: string) => Promise<CdpTransport>
}

interface CdpErrorPayload {
  readonly code: number
  readonly message: string
}

interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
  readonly result?: unknown
  readonly error?: CdpErrorPayload
}

interface PendingCall {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const DEFAULT_TIMEOUT_MS = 15_000

export class CdpConnection {
  private readonly transport: CdpTransport
  private readonly timeoutMs: number
  private readonly pending = new Map<number, PendingCall>()
  private readonly listeners = new Set<CdpEventListener>()
  private nextId = 1
  private closed = false

  private constructor(transport: CdpTransport, timeoutMs: number) {
    this.transport = transport
    this.timeoutMs = timeoutMs
    transport.onMessage((message) => this.receive(message))
    transport.onClose((reason) => this.fail(reason === '' ? 'The browser connection closed' : reason))
  }

  static async connect(url: string, options: CdpConnectOptions = {}): Promise<CdpConnection> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const factory = options.transport ?? ((target: string) => openWebSocket(target, timeoutMs))
    let transport: CdpTransport
    try {
      transport = await factory(url)
    } catch (error) {
      throw new BrowserError(
        'browser_launch_failed',
        `The browser debugging endpoint was unreachable (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    return new CdpConnection(transport, timeoutMs)
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** Send one protocol call. `sessionId` targets a page inside the browser. */
  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) {
      return Promise.reject(new BrowserError('browser_cdp_error', 'The browser connection is closed'))
    }
    const id = this.nextId
    this.nextId += 1
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BrowserError('browser_cdp_error', `The browser did not answer ${method} in time`))
      }, this.timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      try {
        this.transport.send(
          JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }),
        )
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(
          new BrowserError(
            'browser_cdp_error',
            `The browser connection failed (${error instanceof Error ? error.message : String(error)})`,
          ),
        )
      }
    })
  }

  on(listener: CdpEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Wait for a single event, optionally scoped to one page session. */
  waitForEvent(
    method: string,
    options: { readonly sessionId?: string; readonly timeoutMs?: number } = {},
  ): Promise<CdpEvent> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    return new Promise<CdpEvent>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const off = this.on((event) => {
        if (event.method !== method) return
        if (options.sessionId !== undefined && event.sessionId !== options.sessionId) return
        if (timer !== undefined) clearTimeout(timer)
        off()
        resolve(event)
      })
      timer = setTimeout(() => {
        off()
        reject(new BrowserError('browser_cdp_error', `The page did not emit ${method} in time`))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }

  close(): void {
    if (this.closed) return
    this.fail('The browser connection was closed')
  }

  private receive(raw: string): void {
    let message: CdpMessage
    try {
      message = JSON.parse(raw) as CdpMessage
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error !== undefined) {
        pending.reject(
          new BrowserError(
            'browser_cdp_error',
            `${pending.method} failed: ${message.error.message} (${message.error.code})`,
          ),
        )
        return
      }
      pending.resolve(message.result)
      return
    }
    if (typeof message.method !== 'string') return
    const event: CdpEvent = {
      method: message.method,
      params: message.params ?? {},
      ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // A listener must never break the protocol loop.
      }
    }
  }

  private fail(reason: string): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new BrowserError('browser_cdp_error', `${pending.method} did not finish: ${reason}`))
    }
    this.pending.clear()
    try {
      this.transport.close()
    } catch {
      // Closing an already-broken socket is fine.
    }
    this.listeners.clear()
  }
}

interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: unknown) => void): void
}

type WebSocketConstructor = new (url: string) => WebSocketLike

function openWebSocket(url: string, timeoutMs: number): Promise<CdpTransport> {
  const ctor = (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket
  if (ctor === undefined) {
    return Promise.reject(new BrowserError('browser_launch_failed', 'This runtime has no WebSocket support'))
  }
  return new Promise<CdpTransport>((resolve, reject) => {
    const socket = new ctor(url)
    const openTimer = setTimeout(() => {
      try {
        socket.close()
      } catch {
        // ignore
      }
      reject(new BrowserError('browser_launch_failed', 'The browser debugging endpoint did not open'))
    }, timeoutMs)
    if (typeof openTimer.unref === 'function') openTimer.unref()
    socket.addEventListener('open', () => {
      clearTimeout(openTimer)
      resolve({
        send: (message: string) => socket.send(message),
        close: () => {
          try {
            socket.close()
          } catch {
            // ignore
          }
        },
        onMessage: (handler) => {
          socket.addEventListener('message', (event) => {
            const data = (event as { data?: unknown }).data
            if (typeof data === 'string') handler(data)
          })
        },
        onClose: (handler) => {
          socket.addEventListener('close', () => handler('The browser connection closed'))
          socket.addEventListener('error', () => handler('The browser connection failed'))
        },
      })
    })
    socket.addEventListener('error', () => {
      clearTimeout(openTimer)
      reject(new BrowserError('browser_launch_failed', 'The browser debugging endpoint refused the connection'))
    })
  })
}
