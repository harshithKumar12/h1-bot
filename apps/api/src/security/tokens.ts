import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Signed, stateless tokens (HMAC-SHA256) plus opaque refresh tokens.
 *
 * - Access token: `base64url(payload).base64url(signature)`, checked against the
 *   session row on every request so logout revokes it immediately.
 * - Device token: same encoding, but bound to a device row instead of a session
 *   and checked against that row on every request so revocation is immediate.
 * - Refresh token: random bytes, only its SHA-256 hash is stored.
 *
 * Pairing codes are not tokens any more: they are short, human-typed secrets
 * stored as HMAC hashes (see `security/pairing.ts`).
 */
const TOKEN_VERSION = 1
const ACCESS = 'access'
const DEVICE = 'device'

export interface AccessTokenPayload {
  readonly v: 1
  readonly typ: 'access'
  readonly sub: string
  readonly sid: string
  readonly iat: number
  readonly exp: number
}

export interface DeviceTokenPayload {
  readonly v: 1
  readonly typ: 'device'
  readonly sub: string
  readonly did: string
  readonly iat: number
  readonly exp: number
}

type TokenPayload = AccessTokenPayload | DeviceTokenPayload

export interface IssuedToken {
  readonly token: string
  readonly expiresAt: number
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function signBody(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class TokenService {
  private readonly secret: string
  private readonly now: () => number

  constructor(secret: string, now: () => number = Date.now) {
    if (secret.trim() === '') throw new Error('TokenService requires a non-empty secret')
    this.secret = secret
    this.now = now
  }

  signAccess(input: { accountId: string; sessionId: string; ttlSeconds: number }): IssuedToken {
    const issuedAt = this.now()
    const expiresAt = issuedAt + input.ttlSeconds * 1000
    const payload: AccessTokenPayload = {
      v: TOKEN_VERSION,
      typ: ACCESS,
      sub: input.accountId,
      sid: input.sessionId,
      iat: issuedAt,
      exp: expiresAt,
    }
    return { token: this.sign(payload), expiresAt }
  }

  verifyAccess(token: string): AccessTokenPayload | null {
    const payload = this.verify(token)
    if (payload === null || payload.typ !== ACCESS) return null
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null
    return payload
  }

  signDevice(input: { accountId: string; deviceId: string; ttlSeconds: number }): IssuedToken {
    const issuedAt = this.now()
    const expiresAt = issuedAt + input.ttlSeconds * 1000
    const payload: DeviceTokenPayload = {
      v: TOKEN_VERSION,
      typ: DEVICE,
      sub: input.accountId,
      did: input.deviceId,
      iat: issuedAt,
      exp: expiresAt,
    }
    return { token: this.sign(payload), expiresAt }
  }

  verifyDevice(token: string): DeviceTokenPayload | null {
    const payload = this.verify(token)
    if (payload === null || payload.typ !== DEVICE) return null
    if (typeof payload.sub !== 'string' || typeof payload.did !== 'string') return null
    return payload
  }

  /** Opaque bearer secret for the session. Only its hash is persisted. */
  newRefreshToken(): string {
    return randomBytes(32).toString('base64url')
  }

  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex')
  }

  private sign(payload: TokenPayload): string {
    const body = encode(JSON.stringify(payload))
    return `${body}.${signBody(body, this.secret)}`
  }

  private verify(token: string): TokenPayload | null {
    const parts = token.split('.')
    if (parts.length !== 2) return null
    const [body, signature] = parts
    if (body === undefined || signature === undefined) return null

    const expected = Buffer.from(signBody(body, this.secret), 'base64url')
    const actual = Buffer.from(signature, 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null

    let parsed: unknown
    try {
      parsed = JSON.parse(decode(body))
    } catch {
      return null
    }
    if (!isRecord(parsed)) return null
    if (parsed.v !== TOKEN_VERSION) return null
    if (typeof parsed.exp !== 'number' || parsed.exp <= this.now()) return null
    if (typeof parsed.iat !== 'number') return null
    if (parsed.typ !== ACCESS && parsed.typ !== DEVICE) return null
    return parsed as unknown as TokenPayload
  }
}
