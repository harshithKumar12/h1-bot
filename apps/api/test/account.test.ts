import { describe, expect, test } from 'bun:test'
import type { AccountProfile } from '@h1bot/contracts'
import { bodyOf, call, createHarness, errorCode, login, signup, TEST_START } from './support/harness.js'

const PASSWORD = 'correct horse battery'

async function profileOf(harness: ReturnType<typeof createHarness>, token: string): Promise<AccountProfile> {
  return bodyOf<AccountProfile>(await call(harness, 'GET', '/account', { token }))
}

describe('GET /account', () => {
  test('returns the signed-in profile; the name starts empty', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'Person@Example.com', PASSWORD)

    const result = await call(harness, 'GET', '/account', { token: session.accessToken })
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ name: '', email: 'person@example.com' })
  })

  test('requires a bearer token and stops working after logout', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    expect((await call(harness, 'GET', '/account')).status).toBe(401)
    expect((await call(harness, 'GET', '/account', { token: 'nonsense' })).status).toBe(401)

    await call(harness, 'POST', '/logout', { token: session.accessToken })
    expect((await call(harness, 'GET', '/account', { token: session.accessToken })).status).toBe(401)
  })
})

describe('PATCH /account', () => {
  test('updates the name and leaves the email alone', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'ada@example.com', PASSWORD)

    const result = await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { name: '  Ada Lovelace  ' } })
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' })
    expect(Object.keys(result.body as object).toSorted()).toEqual(['email', 'name'])

    expect(await profileOf(harness, session.accessToken)).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' })
    expect((await harness.store.findAccountById(session.accountId))?.name).toBe('Ada Lovelace')
  })

  test('updates the email: it is normalised and becomes the login address', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'old@example.com', PASSWORD)

    const result = await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { email: ' New@Example.COM ' } })
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ name: '', email: 'new@example.com' })

    expect((await login(harness, 'new@example.com', PASSWORD)).accountId).toBe(session.accountId)
    const old = await call(harness, 'POST', '/account/login', { body: { email: 'old@example.com', password: PASSWORD } })
    expect(old.status).toBe(401)
    expect(errorCode(old)).toBe('invalid_credentials')
  })

  test('a partial update keeps fields that were left out', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'partial@example.com', PASSWORD)

    await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { name: 'Grace' } })
    await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { email: 'grace@example.com' } })
    expect(await profileOf(harness, session.accessToken)).toEqual({ name: 'Grace', email: 'grace@example.com' })
  })

  test('an empty patch changes nothing and does not touch updatedAt', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'settled@example.com', PASSWORD)

    const result = await call(harness, 'PATCH', '/account', { token: session.accessToken, body: {} })
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ name: '', email: 'settled@example.com' })
    expect((await harness.store.findAccountById(session.accountId))?.updatedAt).toBe(TEST_START)
  })

  test('rejects an email another account already uses', async () => {
    const harness = createHarness()
    const first = await signup(harness, 'first@example.com', PASSWORD)
    await signup(harness, 'second@example.com', PASSWORD)

    const result = await call(harness, 'PATCH', '/account', {
      token: first.accessToken,
      body: { email: 'SECOND@example.com' },
    })
    // The contract lists 400, not 409, for this operation.
    expect(result.status).toBe(400)
    expect(errorCode(result)).toBe('email_taken')
  })

  test('validates the fields it is given', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'strict@example.com', PASSWORD)

    const badEmail = await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { email: 'not-an-email' } })
    expect(badEmail.status).toBe(400)
    expect(errorCode(badEmail)).toBe('invalid_email')

    const badName = await call(harness, 'PATCH', '/account', { token: session.accessToken, body: { name: 42 } })
    expect(badName.status).toBe(400)
    expect(errorCode(badName)).toBe('invalid_name')

    const longName = await call(harness, 'PATCH', '/account', {
      token: session.accessToken,
      body: { name: 'x'.repeat(121) },
    })
    expect(longName.status).toBe(400)
    expect(errorCode(longName)).toBe('invalid_name')

    const notObject = await call(harness, 'PATCH', '/account', { token: session.accessToken, rawBody: '"text"', headers: { 'content-type': 'application/json' } })
    expect(notObject.status).toBe(400)
    expect(errorCode(notObject)).toBe('invalid_body')

    // Nothing was written.
    expect(await profileOf(harness, session.accessToken)).toEqual({ name: '', email: 'strict@example.com' })
  })

  test('requires a bearer token', async () => {
    const harness = createHarness()
    const result = await call(harness, 'PATCH', '/account', { body: { name: 'Nobody' } })
    expect(result.status).toBe(401)
  })
})
