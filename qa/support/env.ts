/**
 * Shared QA helpers (S10): temp directories, a controllable clock, entitlement
 * cache fixtures and a raw HTTP client.
 *
 * QA lives outside the workspace packages on purpose: it imports the public
 * package entrypoints by relative path (the repo root has no `@h1bot/*` links),
 * exercises them end to end and never reaches into module internals.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Entitlement } from '../../packages/contracts/src/index.js'

export const DAY_MS = 24 * 60 * 60 * 1000

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function tempDir(prefix = 'h1bot-qa-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function cleanupDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  } catch {
    // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
  }
}

/** Poll a predicate instead of sleeping for a fixed time. */
export async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 10_000,
  intervalMs = 25,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: T | undefined
  for (;;) {
    last = await read()
    if (done(last)) return last
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs}ms`)
    await sleep(intervalMs)
  }
}

export interface QaClock {
  now(): number
  set(value: number): void
  advance(ms: number): void
}

export function makeClock(start = Date.now()): QaClock {
  let current = start
  return {
    now: () => current,
    set: (value) => {
      current = value
    },
    advance: (ms) => {
      current += ms
    },
  }
}

/** A plan that can create bots and start tasks at the given instant. */
export function qaEntitlement(overrides: Partial<Entitlement> = {}, now = Date.now()): Entitlement {
  return {
    accountId: 'acct_qa',
    plan: 'monthly',
    status: 'active',
    botLimit: 10,
    botsUsed: 0,
    deviceLimit: 3,
    trialEndsAt: now - DAY_MS,
    periodEndsAt: now + 30 * DAY_MS,
    features: { automation: true, integrations: true },
    updatedAt: now,
    ...overrides,
  }
}

export interface CacheOptions {
  /** Defaults to the entitlement's own freshness; pass to model a stale cache. */
  readonly fetchedAt?: number
  readonly account?: { readonly email: string; readonly name: string } | null
  readonly devices?: number
}

/** Write the on-disk cache the entitlement service reads at boot (A7). */
export function writeEntitlementCache(
  path: string,
  entitlement: Entitlement,
  now = Date.now(),
  options: CacheOptions = {},
): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      accountId: entitlement.accountId,
      entitlement,
      account: options.account === undefined ? { email: 'qa@example.com', name: 'QA' } : options.account,
      devices: options.devices ?? 1,
      fetchedAt: options.fetchedAt ?? now,
    }),
    { mode: 0o600 },
  )
}

/** Every `H1BOT_*` path inside one disposable directory. */
export function serverEnv(
  dir: string,
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    H1BOT_DATA_DIR: dir,
    H1BOT_DB_PATH: join(dir, 'h1bot.db'),
    H1BOT_SNAPSHOT_DIR: join(dir, 'snapshots'),
    H1BOT_WORKSPACE_ROOT: join(dir, 'workspaces'),
    H1BOT_LOCK_PATH: join(dir, 'local-server.lock'),
    H1BOT_DESCRIPTOR_PATH: join(dir, 'local-server.json'),
    H1BOT_ENTITLEMENT_CACHE: join(dir, 'entitlement-cache.json'),
    H1BOT_LOCAL_PORT: '0',
    H1BOT_LOCAL_HOST: '127.0.0.1',
    H1BOT_AUTO_RESUME: 'false',
    H1BOT_LEASE_TTL_MS: '1500',
    H1BOT_HEARTBEAT_MS: '200',
    H1BOT_ENTITLEMENT_TTL_MS: '60000',
    H1BOT_OFFLINE_GRACE_MS: String(DAY_MS),
    H1BOT_AUTOMATION_TICK_MS: '1000',
    ...overrides,
  }
}

export interface RawResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly body: string
}

export interface RawRequestOptions {
  readonly method?: string
  readonly headers?: Record<string, string | string[]>
  readonly body?: string
  readonly timeoutMs?: number
}

/**
 * A raw HTTP/1.1 request. `fetch` refuses to set `Host` and collapses duplicate
 * headers, so the guard's Host/duplicate-token/Origin checks need `node:http`
 * with explicit headers.
 */
export function rawRequest(url: string, options: RawRequestOptions = {}): Promise<RawResponse> {
  const target = new URL(url)
  return new Promise<RawResponse>((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.setTimeout(options.timeoutMs ?? 10_000, () => {
      req.destroy(new Error('raw request timed out'))
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

export function parseJson<T = unknown>(text: string): T {
  return JSON.parse(text) as T
}

export interface SocketRequestOptions {
  readonly method?: string
  readonly path?: string
  /** Values are written verbatim; an array writes the header once per item. */
  readonly headers?: Record<string, string | readonly string[]>
  readonly body?: string
  readonly timeoutMs?: number
}

function parseRawResponse(text: string): RawResponse {
  const split = text.indexOf('\r\n\r\n')
  const head = split === -1 ? text : text.slice(0, split)
  const body = split === -1 ? '' : text.slice(split + 4)
  const lines = head.split('\r\n')
  const status = Number(/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(lines[0] ?? '')?.[1] ?? 0)
  const headers: Record<string, string | string[]> = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    const existing = headers[name]
    if (existing === undefined) headers[name] = value
    else if (Array.isArray(existing)) existing.push(value)
    else headers[name] = [existing, value]
  }
  return { status, headers, body }
}

/**
 * A raw HTTP/1.1 request over a plain socket. `node:http` collapses a
 * duplicate header array into one line (and refuses some Host values), so the
 * local-API attack tests need byte-level control.
 */
export function socketRequest(
  host: string,
  port: number,
  options: SocketRequestOptions = {},
): Promise<RawResponse> {
  const method = options.method ?? 'GET'
  const path = options.path ?? '/'
  const headers = options.headers ?? {}
  const lines = [`${method} ${path} HTTP/1.1`]
  const has = (name: string): boolean =>
    Object.keys(headers).some((key) => key.toLowerCase() === name)
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) for (const item of value) lines.push(`${name}: ${item}`)
    else lines.push(`${name}: ${value}`)
  }
  if (!has('host')) lines.push(`Host: ${host}:${port}`)
  if (options.body !== undefined && !has('content-length') && !has('transfer-encoding')) {
    lines.push(`Content-Length: ${Buffer.byteLength(options.body, 'utf8')}`)
  }
  lines.push('Connection: close')
  const payload = `${lines.join('\r\n')}\r\n\r\n${options.body ?? ''}`

  return new Promise<RawResponse>((resolve, reject) => {
    const socket = connect({ host, port })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => socket.destroy(new Error('raw socket timed out')), options.timeoutMs ?? 10_000)
    socket.on('connect', () => socket.write(payload, 'utf8'))
    socket.on('data', (chunk: Buffer) => chunks.push(chunk))
    socket.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    socket.on('end', () => {
      clearTimeout(timer)
      resolve(parseRawResponse(Buffer.concat(chunks).toString('utf8')))
    })
  })
}

export interface JsonCallOptions {
  readonly headers?: Record<string, string>
  readonly rawBody?: string
}

/** JSON helper for clients other than the guarded local API (e.g. apps/api). */
export async function jsonCall(
  url: string,
  method: string,
  body?: unknown,
  options: JsonCallOptions = {},
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const headers = new Headers(options.headers)
  let payload: string | undefined
  if (options.rawBody !== undefined) payload = options.rawBody
  else if (body !== undefined) {
    payload = JSON.stringify(body)
    headers.set('content-type', 'application/json')
  }
  const response = await fetch(url, {
    method,
    headers,
    ...(payload === undefined ? {} : { body: payload }),
  })
  const text = await response.text()
  return {
    status: response.status,
    body: text === '' ? null : parseJson(text),
    headers: response.headers,
  }
}
