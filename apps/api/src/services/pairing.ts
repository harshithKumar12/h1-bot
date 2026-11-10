import type { PairingCode } from '@h1bot/contracts'
import type { ApiConfig } from '../config.js'
import { badRequest, rateLimited, type ApiError } from '../http/errors.js'
import type { RateLimiter, RateLimitRule } from '../http/rate-limit.js'
import type { ApiStore, PairingCodeRecord, StoreTransaction } from '../ports/store.js'
import { generatePairingCode, hashPairingCode, normalizePairingCode } from '../security/pairing.js'
import type { AccountAuthContext } from './auth.js'

/**
 * Device pairing codes.
 *
 * `POST /devices/pairing-codes` mints a one-time code for the signed-in
 * website user; the app redeems it with `POST /device/pair`. Only the HMAC hash
 * is persisted, and redemption is a single conditional update in the store, so
 * a code can be used at most once even when two requests race.
 *
 * Failures for missing, wrong, expired, already-used and wrong-account codes
 * are deliberately indistinguishable: one status, one code, one message.
 */
export interface PairingDeps {
  readonly store: ApiStore
  readonly config: ApiConfig
  readonly now: () => number
  readonly newId: () => string
  readonly limiter: RateLimiter
}

/** Five codes per ten minutes per account is plenty for a real user. */
export const PAIRING_CODE_CREATE_RULE: RateLimitRule = { limit: 5, windowMs: 10 * 60 * 1000 }
/** Ten failed redemptions per minute per IP. */
export const PAIRING_CODE_FAILED_REDEEM_RULE: RateLimitRule = { limit: 10, windowMs: 60 * 1000 }

const GENERIC_PAIRING_ERROR = 'This pairing code is not valid. Start pairing again.'

export function pairingCodeInvalid(): ApiError {
  return badRequest('pairing_code_invalid', GENERIC_PAIRING_ERROR)
}

function createKey(accountId: string): string {
  return `pair:create:${accountId}`
}

function redeemKey(ip: string | null): string {
  return `pair:redeem:${ip ?? 'unknown'}`
}

/** `POST /devices/pairing-codes` — invalidates older unused codes for the account. */
export async function createPairingCode(
  deps: PairingDeps,
  auth: AccountAuthContext,
): Promise<PairingCode> {
  const decision = deps.limiter.take(createKey(auth.accountId), PAIRING_CODE_CREATE_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const now = deps.now()
  const code = generatePairingCode()
  const record: PairingCodeRecord = {
    id: deps.newId(),
    accountId: auth.accountId,
    codeHash: hashPairingCode(deps.config.pairingSecret, code),
    createdAt: now,
    expiresAt: now + deps.config.pairingCodeTtlSeconds * 1000,
    usedAt: null,
  }

  await deps.store.transaction(async (tx) => {
    await tx.invalidatePairingCodes(auth.accountId, now)
    await tx.createPairingCode(record)
  })

  return { code, expiresAt: record.expiresAt }
}

/**
 * Consumes a code exactly once and returns the consumed row (which names the
 * account it was minted for). Any failure is the same generic error.
 *
 * `expectedAccountId` is the caller's account when it presented a bearer token;
 * a code minted for a different account is rejected without revealing that the
 * code existed. The consumption happens inside the caller's transaction, so a
 * later failure rolls it back instead of burning the code.
 *
 * `expectedAccountId === null` means the app proved itself with the code alone.
 */
export async function redeemPairingCode(
  deps: PairingDeps,
  tx: StoreTransaction,
  expectedAccountId: string | null,
  rawCode: string,
  ip: string | null,
): Promise<PairingCodeRecord> {
  const key = redeemKey(ip)
  const decision = deps.limiter.check(key, PAIRING_CODE_FAILED_REDEEM_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const code = normalizePairingCode(rawCode)
  const consumed =
    code.length > 0
      ? await tx.consumePairingCodeAnyAccount(
          hashPairingCode(deps.config.pairingSecret, code),
          deps.now(),
        )
      : null

  if (consumed === null || (expectedAccountId !== null && consumed.accountId !== expectedAccountId)) {
    deps.limiter.hit(key, PAIRING_CODE_FAILED_REDEEM_RULE)
    throw pairingCodeInvalid()
  }

  // A successful redemption clears earlier typos for this IP.
  deps.limiter.reset(key)
  return consumed
}
