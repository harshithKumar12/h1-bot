import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const LAUNCH_TOKEN_PREFIX = 'h1b_'

/** A fresh per-launch token. Only this process and the app UI ever see it. */
export function createLaunchToken(bytes = 32): string {
  return `${LAUNCH_TOKEN_PREFIX}${randomBytes(bytes).toString('base64url')}`
}

export function isWellFormedLaunchToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^h1b_[A-Za-z0-9_-]{32,128}$/.test(value)
  )
}

/**
 * Compare digests, not raw strings: `timingSafeEqual` needs equal lengths, and
 * hashing first keeps the comparison constant-time without leaking length.
 */
export function timingSafeEqualString(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = createHash('sha256').update(a, 'utf8').digest()
  const right = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(left, right)
}
