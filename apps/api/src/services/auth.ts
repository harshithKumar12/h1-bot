import type { ApiConfig } from '../config.js'
import { trialEntitlement } from '../domain/entitlement.js'
import { badRequest, conflict, unauthorized } from '../http/errors.js'
import { hashPassword, verifyPassword } from '../security/password.js'
import type { TokenService } from '../security/tokens.js'
import {
  DuplicateEmailError,
  type AccountRecord,
  type ApiStore,
  type SessionRecord,
} from '../ports/store.js'

/**
 * Accounts and sessions (A1, A4). Passwords are scrypt hashes, refresh tokens
 * are stored only as SHA-256 hashes, and access tokens are session-bound so
 * logout invalidates them on the next request.
 */
export interface AuthDeps {
  readonly store: ApiStore
  readonly tokens: TokenService
  readonly config: ApiConfig
  readonly now: () => number
  readonly newId: () => string
}

export interface AuthSessionResponse {
  readonly accountId: string
  readonly accessToken: string
  readonly refreshToken: string
  /** Epoch ms at which `accessToken` stops working. */
  readonly expiresAt: number
}

/** Anything the pairing/device services need: they are account-scoped only. */
export interface AccountAuthContext {
  readonly accountId: string
}

export interface AuthContext extends AccountAuthContext {
  readonly sessionId: string
}

export interface DeviceAuthContext extends AccountAuthContext {
  readonly deviceId: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_EMAIL_LENGTH = 254
const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 1024

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_body', 'Request body must be an object.')
  }
  return value as Record<string, unknown>
}

/** Validates and normalises an email (lower-cased, trimmed). Shared with `PATCH /account`. */
export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('invalid_email', 'Enter a valid email address.')
  const email = value.trim().toLowerCase()
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw badRequest('invalid_email', 'Enter a valid email address.')
  }
  return email
}

function readPassword(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('invalid_password', `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw badRequest('invalid_password', `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  if (value.length > MAX_PASSWORD_LENGTH) {
    throw badRequest('invalid_password', 'That password is too long.')
  }
  return value
}

function createSession(deps: AuthDeps, accountId: string, now: number): {
  session: SessionRecord
  refreshToken: string
} {
  const refreshToken = deps.tokens.newRefreshToken()
  return {
    session: {
      id: deps.newId(),
      accountId,
      refreshTokenHash: deps.tokens.hashRefreshToken(refreshToken),
      createdAt: now,
      expiresAt: now + deps.config.sessionTtlSeconds * 1000,
      revokedAt: null,
    },
    refreshToken,
  }
}

function respondWithSession(deps: AuthDeps, accountId: string, sessionId: string, refreshToken: string): AuthSessionResponse {
  const access = deps.tokens.signAccess({
    accountId,
    sessionId,
    ttlSeconds: deps.config.accessTokenTtlSeconds,
  })
  return {
    accountId,
    accessToken: access.token,
    refreshToken,
    expiresAt: access.expiresAt,
  }
}

/** `POST /account/signup` — creates the account and starts the 10-day trial. */
export async function signup(deps: AuthDeps, body: unknown): Promise<AuthSessionResponse> {
  const input = asRecord(body)
  const email = normalizeEmail(input.email)
  const password = readPassword(input.password)
  const now = deps.now()
  const passwordHash = await hashPassword(password)

  const accountId = deps.newId()
  const { session, refreshToken } = createSession(deps, accountId, now)
  const account: AccountRecord = {
    id: accountId,
    email,
    // Sign-up carries no name; `PATCH /account` fills it in.
    name: '',
    passwordHash,
    createdAt: now,
    updatedAt: now,
  }

  try {
    await deps.store.transaction(async (tx) => {
      await tx.createAccount(account)
      await tx.saveEntitlement(trialEntitlement(accountId, now))
      await tx.createSession(session)
    })
  } catch (error) {
    if (error instanceof DuplicateEmailError) {
      throw conflict('email_taken', 'An account with this email already exists. Sign in instead.')
    }
    throw error
  }

  return respondWithSession(deps, accountId, session.id, refreshToken)
}

/** `POST /account/login` */
export async function login(deps: AuthDeps, body: unknown): Promise<AuthSessionResponse> {
  const input = asRecord(body)
  const email = normalizeEmail(input.email)
  const password = readPassword(input.password)
  const now = deps.now()

  const account = await deps.store.findAccountByEmail(email)
  if (account === null) {
    // Spend comparable time for unknown emails so the response cannot be used
    // to enumerate accounts.
    await hashPassword(password)
    throw unauthorized('invalid_credentials', 'Email or password is incorrect.')
  }

  const valid = await verifyPassword(password, account.passwordHash)
  if (!valid) throw unauthorized('invalid_credentials', 'Email or password is incorrect.')

  const { session, refreshToken } = createSession(deps, account.id, now)
  await deps.store.createSession(session)
  return respondWithSession(deps, account.id, session.id, refreshToken)
}

/** Resolves the bearer token to an account and an unrevoked session. */
export async function authenticate(deps: AuthDeps, authorization: string | null): Promise<AuthContext> {
  const token = bearerToken(authorization)
  if (token === null) throw unauthorized()

  const payload = deps.tokens.verifyAccess(token)
  if (payload === null) throw unauthorized('invalid_token', 'Missing or invalid credentials.')

  const session = await deps.store.findSessionById(payload.sid)
  if (
    session === null ||
    session.accountId !== payload.sub ||
    session.revokedAt !== null ||
    session.expiresAt <= deps.now()
  ) {
    throw unauthorized('session_expired', 'Your session has ended. Sign in again.')
  }
  return { accountId: session.accountId, sessionId: session.id }
}

/**
 * Resolves a device credential to its account. The device row is re-read on
 * every request, so revoking a computer takes effect on its next call even
 * though the token itself is stateless.
 */
export async function authenticateDevice(
  deps: AuthDeps,
  authorization: string | null,
): Promise<DeviceAuthContext> {
  const token = bearerToken(authorization)
  if (token === null) throw unauthorized()

  const payload = deps.tokens.verifyDevice(token)
  if (payload === null) throw unauthorized('invalid_token', 'Missing or invalid credentials.')

  const device = await deps.store.findDevice(payload.sub, payload.did)
  if (device === null || device.revokedAt !== null) {
    throw unauthorized('device_revoked', 'This computer is no longer authorized. Pair it again.')
  }
  return { accountId: device.accountId, deviceId: device.id }
}

/**
 * Accepts either a session or a device credential. Reads that belong to the
 * account (profile, devices, entitlement) use this; session-only operations
 * keep calling `authenticate`.
 */
export async function authenticateAccount(
  deps: AuthDeps,
  authorization: string | null,
): Promise<AccountAuthContext> {
  const token = bearerToken(authorization)
  if (token === null) throw unauthorized()
  if (deps.tokens.verifyDevice(token) !== null) return authenticateDevice(deps, authorization)
  return authenticate(deps, authorization)
}

/**
 * `POST /device/pair` may be called by an app that has no session yet. A missing
 * header is fine (the code is the proof); a present but invalid header is not.
 */
export async function optionalAccount(
  deps: AuthDeps,
  authorization: string | null,
): Promise<AccountAuthContext | null> {
  if (authorization === null || authorization.trim() === '') return null
  return authenticateAccount(deps, authorization)
}

function bearerToken(authorization: string | null): string | null {
  if (authorization === null) return null
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  return match?.[1] ?? null
}

/** `POST /logout` — invalidates exactly one session. */
export async function logout(deps: AuthDeps, context: AuthContext): Promise<void> {
  await deps.store.revokeSession(context.sessionId, deps.now())
}
