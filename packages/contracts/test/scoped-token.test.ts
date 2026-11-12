import { describe, expect, test } from 'bun:test'
import {
  hashToolArgs,
  signScopedToken,
  verifyScopedToken,
  type ExpectedTokenScope,
} from '../src/index.js'

const key = 'a'.repeat(32)
const scope: ExpectedTokenScope = {
  runId: 'run_1',
  stepId: 'step_1',
  tool: 'network',
  argsHash: hashToolArgs({ url: 'https://mail.example.test/send', body: 'hi' }),
}

function mint(overrides: Partial<Parameters<typeof signScopedToken>[0]> = {}) {
  return signScopedToken(
    {
      runId: scope.runId,
      stepId: scope.stepId,
      tool: scope.tool,
      argsHash: scope.argsHash,
      expiresAt: 2_000,
      approver: 'human:owner',
      ...overrides,
    },
    key,
  )
}

describe('HX7 scoped approval token', () => {
  test('args hash is order-independent and changes with the args', () => {
    expect(hashToolArgs({ a: 1, b: 2 })).toBe(hashToolArgs({ b: 2, a: 1 }))
    expect(hashToolArgs({ a: 1 })).not.toBe(hashToolArgs({ a: 2 }))
  })

  test('a correct, live token verifies', () => {
    expect(verifyScopedToken(mint(), scope, key, 1_000)).toEqual({ ok: true })
  })

  test('expired, mismatched and tampered tokens are rejected', () => {
    expect(verifyScopedToken(mint(), scope, key, 2_000)).toEqual({ ok: false, reason: 'expired' })
    expect(verifyScopedToken(mint(), { ...scope, stepId: 'step_2' }, key, 1_000)).toEqual({
      ok: false,
      reason: 'mismatch',
    })
    expect(verifyScopedToken(mint(), { ...scope, argsHash: 'other' }, key, 1_000)).toEqual({
      ok: false,
      reason: 'mismatch',
    })
    const forged = { ...mint(), approver: 'human:someone-else' }
    expect(verifyScopedToken(forged, scope, key, 1_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
    expect(verifyScopedToken(mint(), scope, 'b'.repeat(32), 1_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  test('minting refuses an empty approver or a short key', () => {
    expect(() => mint({ approver: '' })).toThrow('approver is required')
    expect(() =>
      signScopedToken(
        {
          runId: scope.runId,
          stepId: scope.stepId,
          tool: scope.tool,
          argsHash: scope.argsHash,
          expiresAt: 2_000,
          approver: 'human:owner',
        },
        'short',
      ),
    ).toThrow('signing key is too short')
  })
})
