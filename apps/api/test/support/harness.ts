import { createHmac, generateKeyPairSync } from 'node:crypto'
import { FakeEmailProvider } from '../../src/adapters/email/fake-provider.js'
import { MemoryStore } from '../../src/adapters/memory-store.js'
import { FakePaymentProvider } from '../../src/adapters/payment/fake-provider.js'
import { createApi, type Api } from '../../src/app.js'
import { loadConfig, type ApiConfig } from '../../src/config.js'
import type { PaymentProviderPort } from '../../src/ports/payment-provider.js'
import type { AuthSessionResponse } from '../../src/services/auth.js'

/** Test harness: in-memory store, fake provider, controllable clock and ids. */
export interface TestClock {
  now: () => number
  set: (value: number) => void
  advance: (ms: number) => void
}

export interface Harness {
  readonly api: Api
  readonly store: MemoryStore
  readonly payment: PaymentProviderPort
  readonly email: FakeEmailProvider
  readonly config: ApiConfig
  readonly clock: TestClock
  /** Unexpected errors reported by the API (normally 500s). */
  readonly errors: unknown[]
}

export const TEST_WEBHOOK_SECRET = 'test-webhook-secret'
export const TEST_PAIRING_SECRET = 'test-pairing-secret'
export const TEST_START = 1_760_000_000_000

/**
 * One Ed25519 key per test run. The private half signs in the API; the public
 * half is what a desktop would pin. Generated at import so no key material is
 * ever committed.
 */
const relayKeyPair = generateKeyPairSync('ed25519')
export const TEST_APPROVAL_SIGNING_KEY = relayKeyPair.privateKey
  .export({ format: 'der', type: 'pkcs8' })
  .toString('base64')
export const TEST_APPROVAL_PUBLIC_KEY = relayKeyPair.publicKey
  .export({ format: 'der', type: 'spki' })
  .toString('base64')

/** Spread into `createHarness({ approvalLinks: TEST_APPROVAL_LINKS })`. */
export const TEST_APPROVAL_LINKS: Partial<ApiConfig['approvalLinks']> = {
  enabled: true,
  signingKey: TEST_APPROVAL_SIGNING_KEY,
  webBaseUrl: 'https://h1bot.test',
}

export function createHarness(
  overrides: {
    config?: Partial<ApiConfig>
    payment?: PaymentProviderPort
    /**
     * Caller address override for per-IP rate limits. Most tests should not set
     * this: the default `peerAddress` plus `H1BOT_TRUSTED_PROXY_HOPS` exercises
     * the real resolver. A function lets a test change the IP mid-run (two
     * harnesses would each get their own limiter).
     */
    clientIp?: string | null | (() => string | null)
    /**
     * Socket peer address seen by the API, i.e. the caller or the closest
     * trusted proxy. Defaults to `203.0.113.7`.
     */
    peerAddress?: string | null | (() => string | null)
    /** Replacement store (a `MemoryStore` subclass) for inspection in tests. */
    store?: MemoryStore
    /** Merged over the loaded relay config, so a test can turn the relay on. */
    approvalLinks?: Partial<ApiConfig['approvalLinks']>
    /** Replacement email adapter; defaults to the fake with an inspectable outbox. */
    email?: FakeEmailProvider
  } = {},
): Harness {
  let current = TEST_START
  const clock: TestClock = {
    now: () => current,
    set: (value) => {
      current = value
    },
    advance: (ms) => {
      current += ms
    },
  }

  let nextId = 0
  const loaded = loadConfig({
    NODE_ENV: 'test',
    H1BOT_TOKEN_SECRET: 'test-token-secret',
    H1BOT_PAIRING_SECRET: TEST_PAIRING_SECRET,
    H1BOT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    H1BOT_DOWNLOAD_SECRET: 'test-download-secret',
    H1BOT_PAYMENT_PROVIDER: 'fake',
    H1BOT_ACCESS_TOKEN_TTL_SECONDS: '3600',
    H1BOT_SESSION_TTL_SECONDS: '2592000',
    H1BOT_PAIRING_CODE_TTL_SECONDS: '600',
  })
  const config: ApiConfig = {
    ...loaded,
    ...overrides.config,
    approvalLinks: {
      ...loaded.approvalLinks,
      ...overrides.config?.approvalLinks,
      ...overrides.approvalLinks,
    },
  }

  const email = overrides.email ?? new FakeEmailProvider()
  const store = overrides.store ?? new MemoryStore()
  const payment =
    overrides.payment ??
    new FakePaymentProvider({
      secret: config.payment.webhookSecret,
      checkoutBaseUrl: config.payment.checkoutBaseUrl,
      checkoutTtlMs: config.payment.checkoutTtlSeconds * 1000,
      now: clock.now,
    })
  const errors: unknown[] = []
  const resolveIp = (): string | null => {
    if (overrides.clientIp === undefined) return null
    return typeof overrides.clientIp === 'function' ? overrides.clientIp() : overrides.clientIp
  }
  const resolvePeer = (): string | null => {
    if (overrides.peerAddress === undefined) return '203.0.113.7'
    return typeof overrides.peerAddress === 'function' ? overrides.peerAddress() : overrides.peerAddress
  }
  const api = createApi({
    store,
    payment,
    email,
    config,
    now: clock.now,
    peerAddress: resolvePeer,
    ...(overrides.clientIp === undefined ? {} : { clientIp: resolveIp }),
    newId: () => {
      nextId += 1
      return `id-${nextId}`
    },
    onError: (error) => {
      errors.push(error)
    },
  })

  return { api, store, payment, email, config, clock, errors }
}

export interface CallOptions {
  token?: string
  body?: unknown
  rawBody?: string
  headers?: Record<string, string>
}

export interface CallResult {
  status: number
  body: unknown
  headers: Headers
}

export async function call(harness: Harness, method: string, path: string, options: CallOptions = {}): Promise<CallResult> {
  const headers = new Headers(options.headers)
  if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`)

  let body: string | undefined
  if (options.rawBody !== undefined) {
    body = options.rawBody
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body)
    headers.set('content-type', 'application/json')
  }

  const request = new Request(`http://api.test${path}`, { method, headers, body })
  const response = await harness.api.handle(request)
  const text = await response.text()
  return {
    status: response.status,
    body: text === '' ? null : (JSON.parse(text) as unknown),
    headers: response.headers,
  }
}

export interface Session {
  readonly accountId: string
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
}

let emailCounter = 0

export async function signup(harness: Harness, email?: string, password = 'correct horse battery'): Promise<Session> {
  emailCounter += 1
  const chosen = email ?? `user${emailCounter}@example.com`
  const result = await call(harness, 'POST', '/account/signup', { body: { email: chosen, password } })
  if (result.status !== 201) throw new Error(`signup failed: ${result.status} ${JSON.stringify(result.body)}`)
  return result.body as Session
}

/** Fresh access token after the clock moved past the previous one. */
export async function login(
  harness: Harness,
  email: string,
  password = 'correct horse battery',
): Promise<Session> {
  const result = await call(harness, 'POST', '/account/login', { body: { email, password } })
  if (result.status !== 200) throw new Error(`login failed: ${result.status} ${JSON.stringify(result.body)}`)
  return result.body as Session
}

export async function signupResponse(harness: Harness, body: unknown): Promise<CallResult> {
  return call(harness, 'POST', '/account/signup', { body })
}

export interface PairingCodeBody {
  readonly code: string
  readonly expiresAt: number
}

/** Mints a one-time pairing code for the signed-in account. */
export async function mintPairingCode(harness: Harness, token: string): Promise<PairingCodeBody> {
  const result = await call(harness, 'POST', '/devices/pairing-codes', { token })
  if (result.status !== 201) throw new Error(`pairing code failed: ${result.status} ${JSON.stringify(result.body)}`)
  return result.body as PairingCodeBody
}

/** Redeems a code and returns the raw result, so tests can assert failures. */
export async function pairDevice(
  harness: Harness,
  token: string,
  code: string,
  deviceName = 'Studio PC',
  platform = 'windows',
): Promise<CallResult> {
  return call(harness, 'POST', '/device/pair', { token, body: { code, deviceName, platform } })
}

export interface SignedWebhook {
  readonly rawBody: string
  readonly signature: string
}

export function signWebhook(rawBody: string, secret = TEST_WEBHOOK_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
}

export function webhookEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'evt_1',
    type: 'subscription.activated',
    provider: 'fake',
    data: {
      accountId: 'unknown',
      plan: 'monthly',
      providerSubscriptionId: 'sub_1',
      periodEndsAt: TEST_START + 30 * 24 * 60 * 60 * 1000,
    },
    ...overrides,
  }
}

/** Posts an event with a valid signature unless `signature` is overridden. */
export async function postWebhook(
  harness: Harness,
  event: unknown,
  options: { secret?: string; signature?: string | null; rawBody?: string } = {},
): Promise<CallResult> {
  const rawBody = options.rawBody ?? JSON.stringify(event)
  const signature =
    options.signature === undefined ? signWebhook(rawBody, options.secret ?? TEST_WEBHOOK_SECRET) : options.signature
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (signature !== null) headers['x-signature'] = signature
  return call(harness, 'POST', '/billing-webhook', { rawBody, headers })
}

export function bodyOf<T>(result: CallResult): T {
  return result.body as T
}

export function errorCode(result: CallResult): string {
  const body = result.body as { code?: string } | null
  return body?.code ?? ''
}

export function authSessionOf(session: Session): AuthSessionResponse {
  return session
}
