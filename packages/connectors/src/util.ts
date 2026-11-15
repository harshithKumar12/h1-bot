import { createHash } from 'node:crypto'
import { ConnectorError } from './errors.js'

const MAX_TITLE = 200
const MAX_BODY = 1_000
const MAX_SNIPPET = 500
const MAX_ADDRESS = 254
const MAX_LIST = 20

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isNonEmptyString(value: unknown, maxLength = 2_048): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength
}

/**
 * One bounded line of visible text: control characters become spaces, runs of
 * whitespace collapse, and long values are truncated. Data from a connector is
 * untrusted, so every string that reaches a nudge goes through this.
 */
export function boundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  let visible = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    visible += code < 32 || code === 127 ? ' ' : char
  }
  const flat = visible.replace(/\s+/g, ' ').trim()
  if (flat === '') return undefined
  return flat.length <= maxLength ? flat : `${flat.slice(0, Math.max(0, maxLength - 3))}...`
}

export function boundedTitle(value: unknown): string | undefined {
  return boundedText(value, MAX_TITLE)
}

export function boundedBody(value: unknown): string | undefined {
  return boundedText(value, MAX_BODY)
}

export function boundedSnippet(value: unknown): string | undefined {
  return boundedText(value, MAX_SNIPPET)
}

/** A canonical, lowercase email address, or undefined when it is not shaped like one. */
export function canonicalEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().toLowerCase()
  if (trimmed.length === 0 || trimmed.length > MAX_ADDRESS) return undefined
  return /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(trimmed) ? trimmed : undefined
}

/** Pull the address out of `Name <address>` without keeping the display name. */
export function emailFromHeader(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const angled = /<([^<>]+)>/.exec(value)
  return canonicalEmail(angled?.[1] ?? value)
}

export function emailList(value: unknown): readonly string[] | undefined {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const addresses: string[] = []
  for (const entry of values) {
    const address = emailFromHeader(entry)
    if (address === undefined) continue
    if (addresses.includes(address)) continue
    addresses.push(address)
    if (addresses.length >= MAX_LIST) break
  }
  return addresses.length === 0 ? undefined : addresses
}

/** Epoch milliseconds from a number, a numeric string or an ISO date string. */
export function toEpochMs(value: unknown, now: number): number | undefined {
  let numeric: number | undefined
  if (typeof value === 'number' && Number.isFinite(value)) numeric = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d{10,17}$/.test(trimmed)) numeric = Number(trimmed)
    else {
      const parsed = Date.parse(trimmed)
      if (Number.isFinite(parsed)) numeric = parsed
    }
  }
  if (numeric === undefined || !Number.isFinite(numeric) || numeric < 0) return undefined
  // A provider clock that is wildly ahead is treated as bad data, not as a
  // reason to nudge about a meeting a decade from now.
  if (numeric > now + 366 * 24 * 60 * 60 * 1_000) return undefined
  return numeric
}

/** `HH:MM` in 24-hour form to minutes after midnight. */
export function parseClockTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim())
  if (match === null) return undefined
  return Number(match[1]) * 60 + Number(match[2])
}

/** A stable, bounded key for dedupe and deterministic ids. */
export function stableKey(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function nudgeIdFor(dedupeKey: string): string {
  return `ndg_${stableKey(dedupeKey).slice(0, 32)}`
}

/** Fail early on a definition mistake; never on untrusted connector data. */
export function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ConnectorError('invalid_config', `${field} must be a positive integer`)
  }
  return value
}
