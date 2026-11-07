import { describe, expect, test } from 'bun:test'
import { TRIAL_DAYS } from '../src/domain/entitlement.js'
import type { AuthSessionResponse } from '../src/services/auth.js'
import {
  bodyOf,
  call,
  createHarness,
  errorCode,
  login,
  signup,
  signupResponse,
  TEST_START,
} from './support/harness.js'

const DAY_MS = 24 * 60 * 60 * 1000

describe('POST /account/signup', () => {
  test('creates the account, starts the trial and returns a session', async () => {
    const harness = createHarness()
    const result = await signupResponse(harness, { email: 'Person@Example.com', password: 'long enough password' })

    expect(result.status).toBe(201)
    const session = bodyOf<AuthSessionResponse>(result)
    expect(session.accountId).toBeTruthy()
    expect(session.accessToken.split('.')).toHaveLength(2)
    expect(session.refreshToken.length).toBeGreaterThan(30)
    expect(session.expiresAt).toBe(TEST_START + 3600 * 1000)
    // Pairing codes moved to POST /devices/pairing-codes; they are not session data.
    expect(Object.keys(session).toSorted()).toEqual(['accessToken', 'accountId', 'expiresAt', 'refreshToken'])
    expect(JSON.stringify(result.body)).not.toContain('pairingCode')

    const account = await harness.store.findAccountByEmail('person@example.com')
    expect(account?.email).toBe('person@example.com')
  })

  test('rejects a duplicate email regardless of casing', async () => {
    const harness = createHarness()
    await signup(harness, 'taken@example.com')
    const result = await signupResponse(harness, { email: 'TAKEN@example.com', password: 'long enough password' })
    expect(result.status).toBe(409)
    expect(errorCode(result)).toBe('email_taken')
  })

  test('validates email and password', async () => {
    const harness = createHarness()
    expect((await signupResponse(harness, { email: 'not-an-email', password: 'long enough' })).status).toBe(400)
    expect(errorCode(await signupResponse(harness, { email: 'a@b.co', password: 'short' }))).toBe('invalid_password')
    expect((await signupResponse(harness, 'string body')).status).toBe(400)
    expect((await signupResponse(harness, { password: 'long enough' })).status).toBe(400)
  })
})

describe('POST /account/login', () => {
  test('returns a new session for valid credentials', async () => {
    const harness = createHarness()
    const original = await signup(harness, 'login@example.com', 'a good password')
    const result = await call(harness, 'POST', '/account/login', {
      body: { email: 'Login@Example.com', password: 'a good password' },
    })
    expect(result.status).toBe(200)
    const session = bodyOf<AuthSessionResponse>(result)
    expect(session.accountId).toBe(original.accountId)
    expect(session.accessToken).not.toBe(original.accessToken)
    expect(session.refreshToken).not.toBe(original.refreshToken)
    expect(Object.keys(session).toSorted()).toEqual(['accessToken', 'accountId', 'expiresAt', 'refreshToken'])
  })

  test('uses one error for unknown email and wrong password', async () => {
    const harness = createHarness()
    await signup(harness, 'known@example.com', 'a good password')

    const wrong = await call(harness, 'POST', '/account/login', {
      body: { email: 'known@example.com', password: 'wrong password' },
    })
    const unknown = await call(harness, 'POST', '/account/login', {
      body: { email: 'nobody@example.com', password: 'wrong password' },
    })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(errorCode(wrong)).toBe('invalid_credentials')
    expect(errorCode(unknown)).toBe('invalid_credentials')
  })
})

describe('authentication and logout', () => {
  test('requires a bearer token', async () => {
    const harness = createHarness()
    expect((await call(harness, 'GET', '/entitlement')).status).toBe(401)
    expect((await call(harness, 'GET', '/entitlement', { token: 'nonsense' })).status).toBe(401)
    expect((await call(harness, 'GET', '/entitlement', { headers: { authorization: 'Basic abc' } })).status).toBe(401)
  })

  test('logout invalidates the current session only', async () => {
    const harness = createHarness()
    const first = await signup(harness, 'multi@example.com')
    const second = await call(harness, 'POST', '/account/login', {
      body: { email: 'multi@example.com', password: 'correct horse battery' },
    })
    const secondSession = bodyOf<AuthSessionResponse>(second)

    expect((await call(harness, 'POST', '/logout', { token: first.accessToken })).status).toBe(204)
    expect((await call(harness, 'GET', '/entitlement', { token: first.accessToken })).status).toBe(401)
    expect((await call(harness, 'GET', '/entitlement', { token: secondSession.accessToken })).status).toBe(200)
  })

  test('an expired access token is rejected', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'expiring@example.com')
    harness.clock.advance(3600 * 1000 + 1)
    const result = await call(harness, 'GET', '/entitlement', { token: session.accessToken })
    expect(result.status).toBe(401)
  })

  test('trial lasts ten days and falls back to Free when it lapses', async () => {
    const harness = createHarness()
    const email = 'trial@example.com'
    const password = 'a good password'
    const session = await signup(harness, email, password)

    const fresh = await call(harness, 'GET', '/entitlement', { token: session.accessToken })
    expect(fresh.status).toBe(200)
    const entitlement = bodyOf<Record<string, unknown>>(fresh)
    expect(entitlement.plan).toBe('trial')
    expect(entitlement.status).toBe('trial')
    expect(entitlement.botLimit).toBe(2)
    expect(entitlement.deviceLimit).toBe(2)
    expect(entitlement.trialEndsAt).toBe(TEST_START + TRIAL_DAYS * DAY_MS)

    // DECISIONS (1): a lapsed trial falls back to Free — active, 2 bots, dates dropped.
    harness.clock.advance(TRIAL_DAYS * DAY_MS + 1)
    const later = await login(harness, email, password)
    const lapsed = await call(harness, 'GET', '/entitlement', { token: later.accessToken })
    expect(lapsed.status).toBe(200)
    const fallback = bodyOf<Record<string, unknown>>(lapsed)
    expect(fallback.plan).toBe('free')
    expect(fallback.status).toBe('active')
    expect(fallback.botLimit).toBe(2)
    expect(fallback.deviceLimit).toBe(2)
    expect(fallback.trialEndsAt).toBe(null)
    expect(fallback.periodEndsAt).toBe(null)
    expect(fallback.botsUsed).toBe(0)
  })
})
