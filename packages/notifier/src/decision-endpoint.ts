import { createHmac } from 'node:crypto'
import { isNonEmptyString, isRecord, safeEqualHex, toFiniteNumber } from './util.js'

/** Query/action vocabulary of the authenticated decision endpoint. */
export const DECISION_ACTIONS = ['approve', 'reject'] as const
export type DecisionAction = (typeof DECISION_ACTIONS)[number]

export interface DecisionPayload {
  readonly requestId: string
  readonly action: DecisionAction
  /** Epoch milliseconds. The link dies here; a late click fails closed. */
  readonly expiresAt: number
}

export interface SignedDecision extends DecisionPayload {
  readonly signature: string
}

export type DecisionVerification =
  | { readonly ok: true; readonly payload: DecisionPayload }
  | { readonly ok: false; readonly reason: 'expired' | 'bad_signature' | 'invalid' }

const MAX_REQUEST_ID_LENGTH = 200
const MIN_KEY_LENGTH = 16

export function isDecisionAction(value: unknown): value is DecisionAction {
  return typeof value === 'string' && (DECISION_ACTIONS as readonly string[]).includes(value)
}

/** The exact string that is MACed; field order is part of the format. */
export function decisionPayloadString(payload: DecisionPayload): string {
  return JSON.stringify([payload.requestId, payload.action, payload.expiresAt])
}

function mac(payload: DecisionPayload, key: string): string {
  return createHmac('sha256', key).update(decisionPayloadString(payload), 'utf8').digest('hex')
}

function assertKey(key: string): void {
  if (typeof key !== 'string' || key.length < MIN_KEY_LENGTH) {
    throw new Error(`decision signing key must be at least ${MIN_KEY_LENGTH} characters`)
  }
}

/**
 * Sign the three fields that go in the approve/reject link. The key is
 * per-install and stays in the app; the link only carries the MAC.
 */
export function signDecision(payload: DecisionPayload, key: string): SignedDecision {
  assertKey(key)
  if (!isNonEmptyString(payload.requestId, MAX_REQUEST_ID_LENGTH)) {
    throw new TypeError('requestId is required')
  }
  if (!isDecisionAction(payload.action)) throw new TypeError('action must be approve or reject')
  if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= 0) {
    throw new TypeError('expiresAt must be a positive epoch-ms value')
  }
  return Object.freeze({ ...payload, signature: mac(payload, key) })
}

/** Build the clickable link from the same fields the verifier reads. */
export function buildDecisionUrl(baseUrl: string, payload: DecisionPayload, key: string): string {
  const signed = signDecision(payload, key)
  const url = new URL(baseUrl)
  url.searchParams.set('requestId', signed.requestId)
  url.searchParams.set('action', signed.action)
  url.searchParams.set('expiresAt', String(signed.expiresAt))
  url.searchParams.set('signature', signed.signature)
  return url.toString()
}

/**
 * Verify a decision request (query parameters or a JSON body). Failures are
 * values, not throws: the endpoint answers 400/410 with the reason and never
 * approves anything it could not verify.
 */
export function verifyDecisionRequest(input: unknown, key: string, now: number): DecisionVerification {
  assertKey(key)
  if (!isRecord(input)) return { ok: false, reason: 'invalid' }

  const { requestId, action, signature } = input
  const expiresAt = toFiniteNumber(input.expiresAt)
  if (!isNonEmptyString(requestId, MAX_REQUEST_ID_LENGTH)) return { ok: false, reason: 'invalid' }
  if (!isDecisionAction(action)) return { ok: false, reason: 'invalid' }
  if (expiresAt === undefined || expiresAt <= 0) return { ok: false, reason: 'invalid' }
  // 64 hex characters; anything else cannot be a SHA-256 MAC.
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) {
    return { ok: false, reason: 'invalid' }
  }

  const payload: DecisionPayload = { requestId, action, expiresAt }
  if (expiresAt <= now) return { ok: false, reason: 'expired' }
  return safeEqualHex(signature.toLowerCase(), mac(payload, key))
    ? { ok: true, payload }
    : { ok: false, reason: 'bad_signature' }
}

/** The approval outcome the durable surface records for a decision action. */
export function decisionOutcome(action: DecisionAction): 'approved' | 'rejected' {
  return action === 'approve' ? 'approved' : 'rejected'
}
