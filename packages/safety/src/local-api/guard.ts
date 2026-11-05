import { createHash, timingSafeEqual } from 'node:crypto'
import { SafetyError } from '../errors.js'
import { guardResponseHeaders } from './headers.js'
import { isWellFormedLaunchToken } from './token.js'

/**
 * Structural request/response types. Node's `IncomingMessage` and
 * `ServerResponse` satisfy them, and tests can pass plain objects.
 */
export interface GuardRequest {
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined
}

export interface GuardResponse {
  statusCode: number
  setHeader(name: string, value: string): unknown
  end(chunk?: string): unknown
}

export type GuardNext = (error?: unknown) => void

export interface GuardDecision {
  readonly ok: boolean
  readonly status: number
  readonly code: string
  readonly message: string
}

const ALLOW = (): GuardDecision => ({ ok: true, status: 200, code: 'ok', message: 'ok' })
const deny = (status: number, code: string, message: string): GuardDecision => ({
  ok: false,
  status,
  code,
  message,
})

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '0:0:0:0:0:0:0:1'])
const LOOPBACK_PREFIX_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/
const DEFAULT_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024
const MAX_TOKEN_LENGTH = 512
const TOKEN_QUERY_NAMES = new Set(['token', 'access_token', 'api_key', 'apikey', 'key', 'auth'])

/** Browser fetch destinations this JSON API never serves. */
const REJECTED_DEST = new Set([
  'document',
  'iframe',
  'frame',
  'embed',
  'object',
  'script',
  'style',
  'image',
  'font',
  'audio',
  'video',
  'track',
  'worker',
  'sharedworker',
  'manifest',
  'report',
])

const SENSITIVE_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization'])

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function headerValues(
  headers: GuardRequest['headers'],
  name: string,
): { readonly values: readonly string[]; readonly duplicated: boolean } {
  const found: string[] = []
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    if (typeof value === 'string') found.push(value)
    else if (Array.isArray(value)) for (const item of value) found.push(String(item))
  }
  const trimmed = found.map((item) => item.trim())
  return { values: trimmed, duplicated: trimmed.length > 1 }
}

function single(headers: GuardRequest['headers'], name: string): string | null {
  const { values, duplicated } = headerValues(headers, name)
  if (duplicated) return null
  return values[0] ?? null
}

/** Strip IPv6 brackets and lower-case, for set membership checks. */
function bareHostname(value: string): string {
  const lower = value.toLowerCase()
  if (lower.startsWith('[') && lower.endsWith(']')) return lower.slice(1, -1)
  return lower
}

export function isLoopbackHostname(hostname: string): boolean {
  if (typeof hostname !== 'string') return false
  const bare = bareHostname(hostname.trim())
  if (LOOPBACK_HOSTNAMES.has(bare)) return true
  return LOOPBACK_PREFIX_V4.test(bare)
}

/** Refuse to bind anything that is reachable from another machine (P7/P8). */
export function assertLoopbackBind(host: string): string {
  if (typeof host !== 'string' || host.length === 0) {
    throw new SafetyError('not_loopback_bind', 'The local API must bind to a loopback address.')
  }
  if (!isLoopbackHostname(host)) {
    throw new SafetyError(
      'not_loopback_bind',
      'The local API must bind to 127.0.0.1 or ::1, never to a network address.',
      { host },
    )
  }
  return host
}

/** Whitespace or an ASCII control character anywhere makes a token unusable. */
function hasWhitespaceOrControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return /\s/.test(value)
}

function assertToken(token: unknown): string {
  if (isWellFormedLaunchToken(token)) return token
  if (
    typeof token === 'string' &&
    token.length >= 16 &&
    token.length <= MAX_TOKEN_LENGTH &&
    !hasWhitespaceOrControl(token)
  ) {
    return token
  }
  throw new SafetyError(
    'invalid_launch_token',
    'The local API needs a launch token of at least 16 characters.',
  )
}

export interface LocalApiGuardOptions {
  /** Per-launch token (checklist P7). Held as a digest, never in clear text. */
  readonly token: string
  /** Port the server actually listens on; the Host header must name it. */
  readonly port?: number
  /** Extra hostnames allowed in the Host header, e.g. a custom loopback alias. */
  readonly allowedHostnames?: readonly string[]
  /** Non-http origins that may call the API, e.g. `h1bot://app` (P9). */
  readonly allowedOrigins?: readonly string[]
  /** Allow the Electron `file://` origin. Off by default. */
  readonly allowFileOrigin?: boolean
  readonly maxBodyBytes?: number
  readonly methods?: readonly string[]
  /** Require the Host header to include the listening port. Default true. */
  readonly requirePort?: boolean
  /** Reject requests whose socket is not loopback. Default true. */
  readonly requireLoopbackRemote?: boolean
  readonly now?: () => number
}

/**
 * The loopback API guard (checklist P7–P13).
 *
 * Every request must carry the per-launch token in an `Authorization: Bearer`
 * or `x-h1bot-token` header. Tokens in the URL are rejected: URLs end up in
 * logs, history and crash reports. The Host header must name a loopback host and
 * the listening port (defeats DNS rebinding), the Origin must be loopback or a
 * declared app origin, browser fetch metadata must describe a normal API call
 * (not a navigation or a subresource), bodies must be JSON with a declared,
 * bounded length, and every response carries CSP and frame protection.
 */
export class LocalApiGuard {
  private readonly tokenDigest: Buffer
  private readonly port: number | undefined
  private readonly allowedHostnames: ReadonlySet<string>
  private readonly allowedOrigins: ReadonlySet<string>
  private readonly allowFileOrigin: boolean
  private readonly maxBodyBytes: number
  private readonly methods: ReadonlySet<string>
  private readonly requirePort: boolean
  private readonly requireLoopbackRemote: boolean
  private readonly now: () => number

  constructor(options: LocalApiGuardOptions) {
    const token = assertToken(options.token)
    this.tokenDigest = sha256(token)
    if (options.port !== undefined) {
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
        throw new SafetyError('invalid_guard_config', 'The local API port must be between 1 and 65535.')
      }
    }
    this.port = options.port
    const hosts = new Set<string>()
    for (const host of options.allowedHostnames ?? []) {
      if (typeof host !== 'string' || !isLoopbackHostname(host)) {
        throw new SafetyError(
          'invalid_guard_config',
          'Only loopback hostnames can be added to the local API allow-list.',
        )
      }
      hosts.add(bareHostname(host))
    }
    this.allowedHostnames = hosts
    const origins = new Set<string>()
    for (const origin of options.allowedOrigins ?? []) {
      if (typeof origin !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(origin)) {
        throw new SafetyError('invalid_guard_config', 'An allowed origin is not a valid origin.')
      }
      if (/\s/.test(origin) || origin.endsWith('/')) {
        throw new SafetyError('invalid_guard_config', 'An allowed origin must not end with a slash.')
      }
      origins.add(origin.toLowerCase())
    }
    this.allowedOrigins = origins
    this.allowFileOrigin = options.allowFileOrigin === true
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    if (!Number.isInteger(this.maxBodyBytes) || this.maxBodyBytes < 1) {
      throw new SafetyError('invalid_guard_config', 'The maximum body size must be a positive integer.')
    }
    this.methods = new Set((options.methods ?? DEFAULT_METHODS).map((method) => method.toUpperCase()))
    this.requirePort = options.requirePort !== false
    this.requireLoopbackRemote = options.requireLoopbackRemote !== false
    this.now = options.now ?? (() => Date.now())
  }

  /** Headers to attach to every response, including errors. */
  responseHeaders(extra?: Readonly<Record<string, string>>): Record<string, string> {
    return guardResponseHeaders(extra ? { extra } : {})
  }

  /** Pure check; no I/O, so it is easy to test and to reuse for upgrades. */
  check(request: GuardRequest): GuardDecision {
    if (typeof request !== 'object' || request === null || typeof request.headers !== 'object') {
      return deny(400, 'invalid_guard_config', 'The request could not be read.')
    }
    const headers = request.headers

    const remote = request.socket?.remoteAddress
    if (this.requireLoopbackRemote && typeof remote === 'string' && remote.length > 0) {
      const bare = remote.startsWith('::ffff:') ? remote.slice('::ffff:'.length) : remote
      if (!isLoopbackHostname(bare)) {
        return deny(403, 'invalid_host', 'The local API only accepts connections from this machine.')
      }
    }

    const method = (request.method ?? 'GET').toUpperCase()
    if (!/^[A-Z]+$/.test(method) || !this.methods.has(method)) {
      return deny(405, 'method_not_allowed', 'That HTTP method is not accepted by the local API.')
    }

    const hostDecision = this.checkHost(single(headers, 'host'))
    if (!hostDecision.ok) return hostDecision

    const tokenDecision = this.checkToken(headers, request.url)
    if (!tokenDecision.ok) return tokenDecision

    const origin = single(headers, 'origin')
    if (headerValues(headers, 'origin').duplicated) {
      return deny(403, 'invalid_origin', 'The request carried more than one Origin header.')
    }
    const fetchSite = single(headers, 'sec-fetch-site')
    const originDecision = this.checkOrigin(origin, fetchSite)
    if (!originDecision.ok) return originDecision

    const fetchDecision = this.checkFetchMetadata(headers, origin)
    if (!fetchDecision.ok) return fetchDecision

    if (headerValues(headers, 'sec-fetch-mode').duplicated) {
      return deny(403, 'invalid_fetch_metadata', 'The request carried more than one fetch mode.')
    }

    // Browser preflights are refused outright: this API serves the app on the
    // same origin and never grants cross-origin browser access.
    if (method === 'OPTIONS' || headerValues(headers, 'access-control-request-method').values.length > 0) {
      return deny(405, 'method_not_allowed', 'The local API does not answer CORS preflight requests.')
    }

    const bodyDecision = this.checkBody(method, headers)
    if (!bodyDecision.ok) return bodyDecision

    return ALLOW()
  }

  /** Node-style middleware: security headers always, then refuse or continue. */
  middleware(): (request: GuardRequest, response: GuardResponse, next: GuardNext) => void {
    return (request, response, next) => {
      for (const [name, value] of Object.entries(this.responseHeaders())) {
        response.setHeader(name, value)
      }
      const decision = this.check(request)
      if (decision.ok) {
        next()
        return
      }
      this.writeDenial(response, decision)
    }
  }

  /**
   * WebSocket upgrades cannot carry an `Authorization` header from the browser,
   * so the token must arrive in `x-h1bot-token`. The same host/origin checks
   * apply and the URL must not contain the token.
   */
  authorizeUpgrade(request: GuardRequest): GuardDecision {
    const decision = this.check({ ...request, method: 'GET' })
    if (!decision.ok) return decision
    const origin = single(request.headers, 'origin')
    if (origin === null) {
      return deny(403, 'invalid_origin', 'A browser upgrade must declare its origin.')
    }
    return ALLOW()
  }

  /** Diagnostics: configuration only, never the token. */
  toJSON(): Record<string, unknown> {
    return {
      port: this.port ?? null,
      allowedHostnames: [...this.allowedHostnames],
      allowedOrigins: [...this.allowedOrigins],
      allowFileOrigin: this.allowFileOrigin,
      maxBodyBytes: this.maxBodyBytes,
      methods: [...this.methods],
      requirePort: this.requirePort,
      requireLoopbackRemote: this.requireLoopbackRemote,
    }
  }

  toString(): string {
    return `LocalApiGuard(port=${this.port ?? 'any'})`
  }

  private writeDenial(response: GuardResponse, decision: GuardDecision): void {
    const body = JSON.stringify({ error: { code: decision.code, message: decision.message } })
    try {
      response.statusCode = decision.status
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')))
      response.end(body)
    } catch {
      // A dead socket is not worth another failure.
    }
  }

  private checkHost(host: string | null): GuardDecision {
    if (host === null || host.length === 0) {
      return deny(403, 'invalid_host', 'The request has no usable Host header.')
    }
    if (host.length > 255 || /[\\/?#@\s]/.test(host)) {
      return deny(403, 'invalid_host', 'The Host header is not a plain host and port.')
    }
    let parsed: URL
    try {
      parsed = new URL(`http://${host}`)
    } catch {
      return deny(403, 'invalid_host', 'The Host header is not a plain host and port.')
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return deny(403, 'invalid_host', 'The Host header must not contain credentials.')
    }
    if (parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0) {
      return deny(403, 'invalid_host', 'The Host header must not contain a path or query.')
    }
    const hostname = bareHostname(parsed.hostname)
    if (!isLoopbackHostname(hostname) && !this.allowedHostnames.has(hostname)) {
      // A literal loopback name is the only defence against DNS rebinding.
      return deny(403, 'invalid_host', 'The local API only answers requests addressed to this machine.')
    }
    if (this.port !== undefined) {
      const portText = parsed.port
      if (portText.length === 0) {
        if (this.requirePort) {
          return deny(403, 'invalid_host', 'The Host header must include the local API port.')
        }
        return ALLOW()
      }
      if (!/^\d{1,5}$/.test(portText) || Number(portText) !== this.port) {
        return deny(403, 'invalid_host', 'The Host header names a different port.')
      }
    }
    return ALLOW()
  }

  private checkToken(headers: GuardRequest['headers'], url: string | undefined): GuardDecision {
    const query = typeof url === 'string' ? url.indexOf('?') : -1
    if (query !== -1) {
      for (const [name] of new URLSearchParams(url?.slice(query + 1) ?? '')) {
        if (TOKEN_QUERY_NAMES.has(name.toLowerCase())) {
          return deny(
            401,
            'invalid_launch_token',
            'Pass the launch token in a request header, not in the URL.',
          )
        }
      }
    }

    const authorization = headerValues(headers, 'authorization')
    const custom = headerValues(headers, 'x-h1bot-token')
    if (authorization.duplicated || custom.duplicated) {
      return deny(401, 'invalid_launch_token', 'The request carried more than one launch token.')
    }
    const bearer = authorization.values[0]
    let fromAuthorization: string | null = null
    if (bearer !== undefined) {
      const match = /^Bearer[ ]+([^\s]+)$/i.exec(bearer)
      if (!match) {
        return deny(401, 'invalid_launch_token', 'The Authorization header must use the Bearer scheme.')
      }
      fromAuthorization = match[1] ?? null
    }
    const fromCustom = custom.values[0] ?? null
    if (fromAuthorization === null && fromCustom === null) {
      return deny(401, 'invalid_launch_token', 'This endpoint needs the per-launch token.')
    }
    if (fromAuthorization !== null && fromCustom !== null && fromAuthorization !== fromCustom) {
      return deny(401, 'invalid_launch_token', 'The request carried two different launch tokens.')
    }
    const provided = fromAuthorization ?? fromCustom ?? ''
    if (!this.matchesToken(provided)) {
      return deny(401, 'invalid_launch_token', 'That launch token is not valid.')
    }
    return ALLOW()
  }

  private matchesToken(provided: string): boolean {
    if (provided.length === 0 || provided.length > MAX_TOKEN_LENGTH) return false
    const digest = sha256(provided)
    return digest.length === this.tokenDigest.length && timingSafeEqual(digest, this.tokenDigest)
  }

  private checkOrigin(origin: string | null, fetchSite: string | null): GuardDecision {
    if (origin === null) {
      // Browsers always send Sec-Fetch-Site; a bare request without either is a
      // native client (the app process or a test), which is fine.
      if (fetchSite !== null) {
        return deny(403, 'invalid_origin', 'A browser request must declare its origin.')
      }
      return ALLOW()
    }
    const value = origin.trim()
    if (value.length === 0) {
      return deny(403, 'invalid_origin', 'The Origin header is empty.')
    }
    if (value === 'null') {
      return deny(403, 'invalid_origin', 'Requests from opaque origins are not allowed.')
    }
    const lower = value.toLowerCase()
    if (lower.startsWith('file://')) {
      if (this.allowFileOrigin) return ALLOW()
      return deny(403, 'invalid_origin', 'This app does not accept requests from local files.')
    }
    if (this.allowedOrigins.has(lower)) return ALLOW()
    if (lower === 'http://127.0.0.1' || lower === 'https://127.0.0.1') {
      return deny(403, 'invalid_origin', 'The Origin header must include the local API port.')
    }
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      return deny(403, 'invalid_origin', 'The Origin header is not a valid origin.')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return deny(403, 'invalid_origin', 'That origin scheme is not allowed.')
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return deny(403, 'invalid_origin', 'An origin must not contain credentials.')
    }
    if (parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0) {
      return deny(403, 'invalid_origin', 'The Origin header must not contain a path or query.')
    }
    const hostname = bareHostname(parsed.hostname)
    if (!isLoopbackHostname(hostname)) {
      return deny(403, 'invalid_origin', 'That web origin may not call the local API.')
    }
    if (this.port !== undefined && parsed.port.length > 0 && Number(parsed.port) !== this.port) {
      return deny(403, 'invalid_origin', 'That origin belongs to a different local port.')
    }
    return ALLOW()
  }

  private checkFetchMetadata(
    headers: GuardRequest['headers'],
    origin: string | null,
  ): GuardDecision {
    const site = single(headers, 'sec-fetch-site')
    if (site !== null) {
      const value = site.toLowerCase()
      if (!/^(?:same-origin|same-site|cross-site|none)$/.test(value)) {
        return deny(403, 'invalid_fetch_metadata', 'The Sec-Fetch-Site header is not valid.')
      }
      if (value === 'same-site' || value === 'cross-site') {
        // Allowed only for an explicitly trusted app origin (`h1bot://app`).
        const trustedAppOrigin =
          origin !== null && this.allowedOrigins.has(origin.trim().toLowerCase())
        if (!trustedAppOrigin) {
          return deny(
            403,
            'invalid_fetch_metadata',
            'Cross-origin browser requests are not accepted by the local API.',
          )
        }
      }
    }

    const mode = single(headers, 'sec-fetch-mode')
    if (mode !== null) {
      const value = mode.toLowerCase()
      if (!/^(?:cors|same-origin|no-cors|navigate)$/.test(value)) {
        return deny(403, 'invalid_fetch_metadata', 'The Sec-Fetch-Mode header is not valid.')
      }
      if (value === 'navigate') {
        return deny(
          403,
          'browser_navigation_denied',
          'The local API refuses browser navigations; only programmatic requests are allowed.',
        )
      }
    }

    const dest = single(headers, 'sec-fetch-dest')
    if (dest !== null) {
      const value = dest.toLowerCase()
      if (!/^[a-z-]{1,32}$/.test(value)) {
        return deny(403, 'invalid_fetch_metadata', 'The Sec-Fetch-Dest header is not valid.')
      }
      if (REJECTED_DEST.has(value)) {
        return deny(
          403,
          'browser_navigation_denied',
          'The local API does not serve pages, frames or subresources.',
        )
      }
      if (value !== 'empty') {
        return deny(403, 'invalid_fetch_metadata', 'That fetch destination is not accepted.')
      }
    }
    return ALLOW()
  }

  private checkBody(method: string, headers: GuardRequest['headers']): GuardDecision {
    const withBody = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
    const encoding = single(headers, 'content-encoding')
    if (encoding !== null && encoding.toLowerCase() !== 'identity') {
      return deny(415, 'invalid_content_type', 'Compressed request bodies are not accepted.')
    }
    const transferEncoding = single(headers, 'transfer-encoding')
    if (transferEncoding !== null && transferEncoding.length > 0) {
      return deny(411, 'missing_content_length', 'The local API needs a declared Content-Length.')
    }
    if (!withBody) return ALLOW()

    const contentType = single(headers, 'content-type')
    const length = single(headers, 'content-length')
    if (contentType !== null && !isJsonContentType(contentType)) {
      return deny(415, 'invalid_content_type', 'Request bodies must be sent as application/json.')
    }
    if (length === null || length.length === 0) {
      // A bodyless DELETE is fine; anything that declares a type must also
      // declare its length, so a chunked or clipped body cannot slip past.
      if (contentType !== null) {
        return deny(411, 'missing_content_length', 'The local API needs a declared Content-Length.')
      }
      return ALLOW()
    }
    if (!/^\d{1,12}$/.test(length)) {
      return deny(400, 'invalid_content_type', 'The Content-Length header is not valid.')
    }
    if (contentType === null) {
      return deny(415, 'invalid_content_type', 'Request bodies must be sent as application/json.')
    }
    if (headerValues(headers, 'cookie').values.length > 0) {
      return deny(403, 'invalid_origin', 'The local API does not accept cookies.')
    }
    if (Number(length) > this.maxBodyBytes) {
      return deny(413, 'body_too_large', 'That request body is too large.')
    }
    return ALLOW()
  }
}

function isJsonContentType(value: string): boolean {
  const [mediaType] = value.split(';')
  if (typeof mediaType !== 'string') return false
  return mediaType.trim().toLowerCase() === 'application/json'
}

/** Headers that must never appear in a log line (P15 helper for S7). */
export function redactRequestHeaders(
  headers: GuardRequest['headers'],
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (SENSITIVE_HEADERS.has(lower) || lower === 'x-h1bot-token' || lower === 'set-cookie') {
      out[lower] = '[redacted]'
      continue
    }
    out[lower] = Array.isArray(value) ? value.join(', ') : String(value)
  }
  return out
}

export function createLocalApiGuard(options: LocalApiGuardOptions): LocalApiGuard {
  return new LocalApiGuard(options)
}
