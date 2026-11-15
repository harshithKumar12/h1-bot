import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto'

/**
 * Secrets for the approval-link relay (A1).
 *
 * Three independent secrets, never interchangeable:
 *
 * 1. **Link token** — 128 random bits, base64url, carried only in the emailed
 *    URL. The relay stores its SHA-256 and nothing else, so a database dump does
 *    not let anyone open a live link.
 * 2. **CSRF token** — HMAC over the account, the scope and a short expiry. It
 *    proves the decision POST came from the page the relay served to that
 *    signed-in account, not from a cross-site form.
 * 3. **Decision signature** — Ed25519 over a canonical line format. The relay
 *    signs a queued decision; the desktop verifies it against a public key
 *    pinned in the app. Neither secret can forge the other.
 */

const LINK_TOKEN_BYTES = 16

/** A single-use link secret: 128 bits of randomness, URL safe. */
export function generateLinkToken(): string {
  return randomBytes(LINK_TOKEN_BYTES).toString('base64url')
}

/** Only this value is stored; the token itself never reaches the database. */
export function hashLinkToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Constant-time comparison of a presented token against the stored hash. */
export function linkTokenMatches(storedHash: string, token: string): boolean {
  const presented = Buffer.from(hashLinkToken(token), 'hex')
  const stored = Buffer.from(storedHash, 'hex')
  if (presented.length !== stored.length || stored.length === 0) return false
  return timingSafeEqual(presented, stored)
}

// --------------------------------------------------------------------- CSRF

function hmac(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('base64url')
}

/**
 * Mints an opaque CSRF token bound to the account and the action it protects.
 * It carries no secret: only the MAC needs the server's key.
 */
export function issueCsrfToken(
  secret: string,
  scope: string,
  accountId: string,
  ttlSeconds: number,
  now: number,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      s: scope,
      a: accountId,
      e: now + ttlSeconds * 1000,
    }),
    'utf8',
  ).toString('base64url')
  return `${payload}.${hmac(secret, payload)}`
}

/**
 * Verifies a CSRF token's MAC, scope, account and expiry. Every failure is
 * `false`; the caller maps that to one generic error.
 */
export function verifyCsrfToken(
  secret: string,
  token: string | null,
  scope: string,
  accountId: string,
  now: number,
): boolean {
  if (token === null) return false
  const [payload, signature, ...rest] = token.split('.')
  if (payload === undefined || signature === undefined || rest.length > 0) return false

  const expected = Buffer.from(hmac(secret, payload), 'utf8')
  const presented = Buffer.from(signature, 'utf8')
  if (expected.length !== presented.length) return false
  if (!timingSafeEqual(expected, presented)) return false

  let claims: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
    claims = parsed as Record<string, unknown>
  } catch {
    return false
  }

  return (
    claims.v === 1 &&
    claims.s === scope &&
    claims.a === accountId &&
    typeof claims.e === 'number' &&
    Number.isSafeInteger(claims.e) &&
    claims.e > now
  )
}

// ------------------------------------------------------------- decision signing

export const DECISION_PAYLOAD_VERSION = 'h1bot.approval-decision.v1'

export interface DecisionSignatureInput {
  readonly capability: string
  readonly argsHash: string
  readonly linkId: string
  readonly requestId: string
  readonly installId: string
  readonly deviceId: string
  readonly action: 'approve' | 'reject'
  readonly decidedAt: number
  readonly nonce: string
  readonly expiresAt: number
}

/**
 * The exact bytes both packages sign and verify. Line-delimited so a field
 * that contains a separator cannot shift the boundary (every field is either
 * a hash, an id or a number; none may contain a newline).
 */
export function canonicalDecisionPayload(input: DecisionSignatureInput): string {
  return [
    DECISION_PAYLOAD_VERSION,
    input.capability,
    input.argsHash,
    input.linkId,
    input.requestId,
    input.installId,
    input.deviceId,
    input.action,
    String(input.decidedAt),
    input.nonce,
    String(input.expiresAt),
  ].join('\n')
}

function readKey(value: string, kind: 'private' | 'public'): KeyObject {
  const trimmed = value.trim()
  if (trimmed.includes('-----BEGIN')) {
    return kind === 'private' ? createPrivateKey(trimmed) : createPublicKey(trimmed)
  }
  const der = Buffer.from(trimmed, 'base64')
  return kind === 'private'
    ? createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    : createPublicKey({ key: der, format: 'der', type: 'spki' })
}

/** Base64 (SPKI DER) form of a public key, i.e. what the desktop pins. */
export function publicKeyForPrivateKey(privateKey: string): string {
  const key = readKey(privateKey, 'private')
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
}

/**
 * Signs queued decisions with the relay's Ed25519 key. Constructed once at boot
 * so a malformed key fails loudly instead of on the first approval.
 */
export class DecisionSigner {
  private readonly key: KeyObject | null
  /** Base64 SPKI DER; `null` when no key is configured. */
  readonly publicKey: string | null

  constructor(privateKey: string | null) {
    if (privateKey === null || privateKey.trim() === '') {
      this.key = null
      this.publicKey = null
      return
    }
    const key = readKey(privateKey, 'private')
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('The approval-relay signing key must be an Ed25519 private key')
    }
    this.key = key
    this.publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
  }

  get enabled(): boolean {
    return this.key !== null
  }

  sign(payload: string): string {
    if (this.key === null) throw new Error('No approval-relay signing key is configured')
    return sign(null, Buffer.from(payload, 'utf8'), this.key).toString('base64url')
  }
}

/**
 * Verifies a decision signature. The relay signs; the desktop calls this with
 * the public key it pins. Duplicated (small) in `packages/runtime-server`, which
 * must not depend on this package; the shared test vector keeps them in sync.
 */
export function verifyDecisionSignature(
  publicKey: string,
  payload: string,
  signature: string,
): boolean {
  try {
    const key = readKey(publicKey, 'public')
    if (key.asymmetricKeyType !== 'ed25519') return false
    return verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}
