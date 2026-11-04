import { describe, expect, test } from 'bun:test'
import { call, createHarness, errorCode } from './support/harness.js'

describe('http surface', () => {
  test('unknown paths are 404 with an ApiError body', async () => {
    const harness = createHarness()
    const result = await call(harness, 'GET', '/nope')
    expect(result.status).toBe(404)
    expect(errorCode(result)).toBe('not_found')
    expect((result.body as { message?: string }).message).toBeTruthy()
  })

  test('a known path with the wrong method is 405 and advertises Allow', async () => {
    const harness = createHarness()
    const result = await call(harness, 'PUT', '/entitlement')
    expect(result.status).toBe(405)
    expect(result.headers.get('allow')).toBe('GET')
    expect(errorCode(result)).toBe('method_not_allowed')
  })

  test('invalid JSON is rejected with 400', async () => {
    const harness = createHarness()
    const result = await call(harness, 'POST', '/account/signup', {
      rawBody: '{not json',
      headers: { 'content-type': 'application/json' },
    })
    expect(result.status).toBe(400)
    expect(errorCode(result)).toBe('invalid_json')

    const empty = await call(harness, 'POST', '/account/signup', {
      rawBody: '',
      headers: { 'content-type': 'application/json' },
    })
    expect(empty.status).toBe(400)
    expect(errorCode(empty)).toBe('invalid_json')
  })

  test('invalid path encoding is a 404, not a crash', async () => {
    const harness = createHarness()
    const result = await call(harness, 'GET', '/device/%E0%A4%A')
    expect(result.status).toBe(404)
    expect(errorCode(result)).toBe('not_found')
  })

  test('responses are not cached', async () => {
    const harness = createHarness()
    const result = await call(harness, 'GET', '/downloads')
    expect(result.headers.get('cache-control')).toBe('no-store')
  })

  test('unexpected errors do not leak internals', async () => {
    const harness = createHarness()
    // Break the store on purpose.
    const broken = createHarness()
    const store = broken.store
    store.findAccountByEmail = async () => {
      throw new Error('connection string postgres://user:secret@host/db')
    }
    const result = await call(broken, 'POST', '/account/login', {
      body: { email: 'a@b.co', password: 'long enough' },
    })
    expect(result.status).toBe(500)
    expect(errorCode(result)).toBe('internal_error')
    expect(JSON.stringify(result.body)).not.toContain('secret')
    expect(broken.errors).toHaveLength(1)

    // The pristine harness still works (no global state leaked).
    expect((await call(harness, 'GET', '/downloads')).status).toBe(200)
  })
})
