import { createHash } from 'node:crypto'

const MAX_DEPTH = 12

function normalizeValue(value: unknown, seen: Set<object>, depth: number): unknown {
  if (depth > MAX_DEPTH) return '[depth]'
  if (typeof value === 'undefined') return '[undefined]'
  if (typeof value === 'function') return '[function]'
  if (typeof value === 'symbol') return '[symbol]'
  if (typeof value === 'bigint') return `[bigint:${value.toString()}]`
  if (typeof value === 'number' && !Number.isFinite(value)) return `[number:${String(value)}]`
  if (value === null || typeof value !== 'object') return value

  if (seen.has(value)) return '[circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => normalizeValue(item, seen, depth + 1))
    }
    if (value instanceof Date) return `[date:${value.toISOString()}]`
    if (value instanceof Uint8Array) return `[bytes:${value.byteLength}]`
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const key of Object.keys(source).toSorted()) {
      Object.defineProperty(out, key, {
        value: normalizeValue(source[key], seen, depth + 1),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * Deterministic JSON used for approval fingerprints. Two calls with the same
 * semantic input hash to the same value regardless of key order.
 */
export function stableStringify(value: unknown): string {
  try {
    const normalized = normalizeValue(value, new Set<object>(), 0)
    const json = JSON.stringify(normalized)
    return json === undefined ? 'null' : json
  } catch {
    return '"[unserializable]"'
  }
}

export function fingerprintValue(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 32)
}
