import { describe, expect, test } from 'bun:test'
import {
  buildDecisionUrl,
  decisionOutcome,
  signDecision,
  verifyDecisionRequest,
} from '../src/index.js'

const KEY = 'install-key-0123456789abcdef'
const OTHER_KEY = 'other-key-fedcba9876543210'
const EXPIRES = 60_000

function payload(overrides: Partial<{ requestId: string; action: 'approve' | 'reject'; expiresAt: number }> = {}) {
  return { requestId: 'apr_1', action: 'approve' as const, expiresAt: EXPIRES, ...overrides }
}

describe('signDecision / verifyDecisionRequest', () => {
  test('round-trips a signed decision', () => {
    const signed = signDecision(payload(), KEY)
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/)

    const result = verifyDecisionRequest(
      { requestId: signed.requestId, action: signed.action, expiresAt: signed.expiresAt, signature: signed.signature },
      KEY,
      1_000,
    )
    expect(result).toEqual({ ok: true, payload: { requestId: 'apr_1', action: 'approve', expiresAt: EXPIRES } })
  })

  test('the approve and reject links both round-trip through the query string', () => {
    for (const action of ['approve', 'reject'] as const) {
      const url = buildDecisionUrl('http://127.0.0.1:9999/approvals/decision', payload({ action }), KEY)
      const query = new URL(url).searchParams
      const result = verifyDecisionRequest(
        {
          requestId: query.get('requestId'),
          action: query.get('action'),
          expiresAt: query.get('expiresAt'),
          signature: query.get('signature'),
        },
        KEY,
        59_999,
      )
      expect(result.ok).toBe(true)
      expect(result.ok && result.payload.action).toBe(action)
    }
  })

  test('rejects an expired request even when the signature is valid', () => {
    const signed = signDecision(payload({ expiresAt: 10_000 }), KEY)
    const result = verifyDecisionRequest(signed, KEY, 10_000)
    expect(result).toEqual({ ok: false, reason: 'expired' })
  })

  test('rejects a signature made with another key', () => {
    const signed = signDecision(payload(), OTHER_KEY)
    const result = verifyDecisionRequest(signed, KEY, 1_000)
    expect(result).toEqual({ ok: false, reason: 'bad_signature' })
  })

  test('rejects a tampered action, request or expiry', () => {
    const signed = signDecision(payload(), KEY)
    expect(verifyDecisionRequest({ ...signed, action: 'reject' }, KEY, 1_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
    expect(verifyDecisionRequest({ ...signed, requestId: 'apr_2' }, KEY, 1_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
    expect(verifyDecisionRequest({ ...signed, expiresAt: EXPIRES - 1 }, KEY, 1_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  test('rejects malformed input with invalid', () => {
    const signed = signDecision(payload(), KEY)
    const cases: unknown[] = [
      null,
      'apr_1',
      {},
      { ...signed, requestId: '' },
      { ...signed, action: 'open' },
      { ...signed, expiresAt: 'soon' },
      { ...signed, expiresAt: -5 },
      { ...signed, signature: 'not-a-mac' },
      { ...signed, signature: undefined },
    ]
    for (const input of cases) {
      expect(verifyDecisionRequest(input, KEY, 1_000)).toEqual({ ok: false, reason: 'invalid' })
    }
    expect(verifyDecisionRequest({ ...signed, signature: 'ABCDEF' }, KEY, 1_000)).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  test('refuses to sign with a short key or bad fields', () => {
    expect(() => signDecision(payload(), 'short')).toThrow()
    expect(() => signDecision(payload({ requestId: '' }), KEY)).toThrow()
    expect(() => signDecision({ requestId: 'apr_1', action: 'open' as never, expiresAt: EXPIRES }, KEY)).toThrow()
    expect(() => signDecision(payload({ expiresAt: 0 }), KEY)).toThrow()
  })

  test('maps actions to durable approval outcomes', () => {
    expect(decisionOutcome('approve')).toBe('approved')
    expect(decisionOutcome('reject')).toBe('rejected')
  })
})
