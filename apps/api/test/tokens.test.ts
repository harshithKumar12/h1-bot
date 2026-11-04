import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { TokenService } from '../src/security/tokens.js'

const START = 1_760_000_000_000

function makeTokens(start = START): { tokens: TokenService; setNow: (value: number) => void } {
  let now = start
  return {
    tokens: new TokenService('unit-test-secret', () => now),
    setNow: (value) => {
      now = value
    },
  }
}

describe('signed tokens', () => {
  test('round-trips an access token', () => {
    const { tokens } = makeTokens()
    const issued = tokens.signAccess({ accountId: 'acct_1', sessionId: 'sess_1', ttlSeconds: 60 })
    expect(issued.expiresAt).toBe(START + 60_000)

    const payload = tokens.verifyAccess(issued.token)
    expect(payload?.sub).toBe('acct_1')
    expect(payload?.sid).toBe('sess_1')
    expect(payload?.typ).toBe('access')
  })

  test('rejects a tampered payload or signature', () => {
    const { tokens } = makeTokens()
    const { token } = tokens.signAccess({ accountId: 'acct_1', sessionId: 'sess_1', ttlSeconds: 60 })
    const [body, signature] = token.split('.') as [string, string]

    const forgedBody = Buffer.from(
      JSON.stringify({ v: 1, typ: 'access', sub: 'acct_2', sid: 'sess_1', iat: START, exp: START + 60_000 }),
    ).toString('base64url')
    expect(tokens.verifyAccess(`${forgedBody}.${signature}`)).toBeNull()
    expect(tokens.verifyAccess(`${body}.${signature.slice(0, -2)}xx`)).toBeNull()
    expect(tokens.verifyAccess('not-a-token')).toBeNull()
    expect(tokens.verifyAccess('')).toBeNull()
  })

  test('rejects expired tokens and tokens signed with another secret', () => {
    let now = START
    const tokens = new TokenService('unit-test-secret', () => now)
    const issued = tokens.signAccess({ accountId: 'acct_1', sessionId: 'sess_1', ttlSeconds: 60 })
    now = START + 60_001
    expect(tokens.verifyAccess(issued.token)).toBeNull()

    const other = new TokenService('another-secret', () => START)
    expect(other.verifyAccess(issued.token)).toBeNull()
  })

  test('access tokens are the only kind this service signs', () => {
    const { tokens } = makeTokens()
    const access = tokens.signAccess({ accountId: 'acct_1', sessionId: 'sess_1', ttlSeconds: 600 })

    // A payload with the old `typ: 'pair'` marker is signed like a real token
    // here on purpose: the type check alone must reject it.
    const forgedBody = Buffer.from(
      JSON.stringify({ v: 1, typ: 'pair', sub: 'acct_1', iat: START, exp: START + 600_000 }),
    ).toString('base64url')
    const forgedSignature = createHmac('sha256', 'unit-test-secret').update(forgedBody).digest('base64url')
    expect(tokens.verifyAccess(`${forgedBody}.${forgedSignature}`)).toBeNull()
    expect(tokens.verifyAccess(access.token)?.typ).toBe('access')
  })

  test('refresh tokens are opaque and hashed deterministically', () => {
    const { tokens } = makeTokens()
    const first = tokens.newRefreshToken()
    const second = tokens.newRefreshToken()
    expect(first).not.toBe(second)
    expect(first.length).toBeGreaterThan(30)
    expect(tokens.hashRefreshToken(first)).toBe(tokens.hashRefreshToken(first))
    expect(tokens.hashRefreshToken(first)).not.toBe(first)
  })

  test('refuses to start without a secret', () => {
    expect(() => new TokenService('   ')).toThrow()
  })
})
