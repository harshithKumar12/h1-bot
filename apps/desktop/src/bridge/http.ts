import { SseParser, type SseMessage } from './sse.js'

/**
 * Thin HTTP/SSE client for the loopback runtime API.
 *
 * The renderer never fetches the local server directly: every call goes through
 * this one client, which always sends the per-launch bearer token and never puts
 * it in a URL, a log line or an error message.
 */

export interface LocalApiTarget {
  /** Base URL, e.g. `http://127.0.0.1:49152`. */
  readonly url: string
  /** Per-launch token from the descriptor file. Never logged. */
  readonly token: string
}

export class LocalApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'LocalApiError'
    this.status = status
    this.code = code
  }
}

type Body = Record<string, unknown>

/** The subset of `fetch` the client uses, so tests can inject a fake. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

export interface LocalApiClientOptions {
  readonly fetchImpl?: FetchLike
}

export class LocalApiClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: FetchLike

  constructor(target: LocalApiTarget, options: LocalApiClientOptions = {}) {
    this.baseUrl = target.url.replace(/\/+$/, '')
    this.token = target.token
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path)
  }

  post<T>(path: string, body: Body = {}): Promise<T> {
    return this.request<T>('POST', path, body)
  }

  put<T>(path: string, body: Body = {}): Promise<T> {
    return this.request<T>('PUT', path, body)
  }

  patch<T>(path: string, body: Body = {}): Promise<T> {
    return this.request<T>('PATCH', path, body)
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path, {})
  }

  /**
   * Open an SSE stream. Returns a synchronous close function; the stream loop
   * runs in the background and reports failures through `onError`.
   */
  openStream(
    path: string,
    onMessage: (message: SseMessage) => void,
    onError?: (error: unknown) => void,
  ): () => void {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await this.fetchImpl(this.url(path), {
          method: 'GET',
          headers: this.headers(false),
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) throw await toError(response)
        if (response.body === null) throw new LocalApiError(500, 'stream_unavailable', 'The local server sent no event stream.')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        const parser = new SseParser()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          for (const message of parser.push(decoder.decode(value, { stream: true }))) onMessage(message)
        }
        for (const message of parser.push(decoder.decode()).concat(parser.flush())) onMessage(message)
      } catch (error) {
        if (!controller.signal.aborted) onError?.(error)
      }
    })()
    return () => controller.abort()
  }

  private async request<T>(method: string, path: string, body?: Body): Promise<T> {
    const hasBody = method !== 'GET' && method !== 'HEAD'
    const response = await this.fetchImpl(this.url(path), {
      method,
      headers: this.headers(hasBody),
      credentials: 'omit',
      cache: 'no-store',
      // The guard rejects a declared JSON type without a length, and `fetch`
      // only adds one when there is a body. Non-GET calls therefore always send
      // at least `{}`.
      ...(hasBody ? { body: JSON.stringify(body ?? {}) } : {}),
    })
    if (!response.ok) throw await toError(response)
    if (response.status === 204) return undefined as T
    const text = await response.text()
    if (text === '') return undefined as T
    return JSON.parse(text) as T
  }

  private url(path: string): string {
    const normalized = path.startsWith('/') ? path : `/${path}`
    return `${this.baseUrl}${normalized}`
  }

  private headers(hasBody: boolean): Record<string, string> {
    return {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    }
  }
}

async function toError(response: Response): Promise<LocalApiError> {
  let code = `http_${response.status}`
  let message = `The local server refused that request (HTTP ${response.status}).`
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } }
    if (typeof body.error?.code === 'string') code = body.error.code
    if (typeof body.error?.message === 'string') message = body.error.message
  } catch {
    // A non-JSON error page still becomes a stable, secret-free error.
  }
  return new LocalApiError(response.status, code, message)
}

/** Parse one SSE message as a JSON event envelope, ignoring malformed frames. */
export function parseSseJson<T>(message: SseMessage): T | null {
  try {
    return JSON.parse(message.data) as T
  } catch {
    return null
  }
}
