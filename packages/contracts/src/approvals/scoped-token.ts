import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { ScopedApprovalToken } from '../ports/approval.js'

export type ScopedTokenBody = Omit<ScopedApprovalToken, 'signature'>

export type TokenVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'expired' | 'mismatch' | 'bad_signature' }

/** What the execution layer must prove before running the approved call. */
export interface ExpectedTokenScope {
  readonly runId: string
  readonly stepId: string
  readonly tool: string
  readonly argsHash: string
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    // Sorting a fresh keys array in place is intentional: canonical() must not mutate its input.
    // eslint-disable-next-line unicorn/no-array-sort
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`
}

/** Deterministic hash of a tool call's arguments (sorted keys, sha256). */
export function hashToolArgs(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex')
}

export function tokenPayload(body: ScopedTokenBody): string {
  return JSON.stringify([
    body.runId,
    body.stepId,
    body.tool,
    body.argsHash,
    body.expiresAt,
    body.approver,
  ])
}

function mac(body: ScopedTokenBody, key: string): string {
  return createHmac('sha256', key).update(tokenPayload(body)).digest('hex')
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Mint the token only after a human decision (HX7). The key is per-install and
 * never leaves the process; the token carries no secret, only a MAC.
 */
export function signScopedToken(body: ScopedTokenBody, key: string): ScopedApprovalToken {
  if (key.length < 16) throw new Error('signing key is too short')
  if (body.approver.trim() === '') throw new Error('approver is required')
  if (!Number.isFinite(body.expiresAt)) throw new Error('expiry is required')
  return Object.freeze({ ...body, signature: mac(body, key) })
}

/**
 * Verify in the tool execution layer. Order matters: a wrong scope is a
 * mismatch even if the MAC is valid (the token was for another call), and an
 * expired token is rejected before any execution.
 */
export function verifyScopedToken(
  token: ScopedApprovalToken,
  expected: ExpectedTokenScope,
  key: string,
  now: number,
): TokenVerification {
  if (
    token.runId !== expected.runId ||
    token.stepId !== expected.stepId ||
    token.tool !== expected.tool ||
    token.argsHash !== expected.argsHash
  ) {
    return { ok: false, reason: 'mismatch' }
  }
  if (token.expiresAt <= now) return { ok: false, reason: 'expired' }
  if (token.approver.trim() === '') return { ok: false, reason: 'bad_signature' }
  return safeEqual(token.signature, mac(token, key))
    ? { ok: true }
    : { ok: false, reason: 'bad_signature' }
}
