import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

/** A fresh opaque id. */
export function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`
}

/** HMAC-SHA256 hex over the exact bytes of `payload`. */
export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex')
}

/** Constant-time comparison of two hex strings; a length mismatch is unequal. */
export function safeEqualHex(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  if (a.length === 0 || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * A short, safe label for a failure. It never returns the error message: a
 * transport error may embed a URL or a payload, and a delivery record is shown
 * in the UI.
 */
export function failureLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'Error'
}

/** Collapse a value to one bounded line so it is safe to show in a UI. */
export function singleLine(value: string, maxLength = 200): string {
  let visible = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    visible += code < 32 || code === 127 ? ' ' : char
  }
  const flat = visible.replace(/\s+/g, ' ').trim()
  return flat.length <= maxLength ? flat : `${flat.slice(0, Math.max(0, maxLength - 3))}...`
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accept a number or a decimal string (URL query parameters are strings). */
export function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return undefined
}

export function isNonEmptyString(value: unknown, maxLength = 2048): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength
}
