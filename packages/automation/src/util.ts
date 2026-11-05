/**
 * Small, dependency-free helpers shared by the automation manager.
 * Everything here is deterministic and safe to unit-test.
 */

let fallbackCounter = 0

/** A fresh opaque id. Uses Web Crypto when available. */
export function newId(prefix: string): string {
  const cryptoObject = globalThis.crypto
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return `${prefix}_${cryptoObject.randomUUID()}`
  }
  fallbackCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter}_${Math.random().toString(36).slice(2, 10)}`
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON with object keys sorted, so hashes and signatures are stable. */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>()

  const walk = (node: unknown): unknown => {
    if (node === null || typeof node === 'number' || typeof node === 'boolean') return node
    if (typeof node === 'string') return node
    if (typeof node === 'bigint') return node.toString()
    if (typeof node === 'undefined') return null
    if (typeof node === 'function' || typeof node === 'symbol') return null
    if (Array.isArray(node)) {
      if (seen.has(node)) throw new TypeError('stableStringify: circular array')
      seen.add(node)
      const result = node.map(walk)
      seen.delete(node)
      return result
    }
    if (isRecord(node)) {
      if (seen.has(node)) throw new TypeError('stableStringify: circular object')
      seen.add(node)
      const result: Record<string, unknown> = {}
      // eslint-disable-next-line unicorn/no-array-sort -- the configured lib target predates Array#toSorted.
      for (const key of Object.keys(node).sort()) result[key] = walk(node[key])
      seen.delete(node)
      return result
    }
    return String(node)
  }

  return JSON.stringify(walk(value))
}

const encoder = new TextEncoder()

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** SHA-256 hex digest. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(input))
  return toHex(digest)
}

/** HMAC-SHA-256 hex digest (webhook signatures, delivery ids). */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return toHex(signature)
}

/** Constant-time string comparison for signatures and tokens. */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return diff === 0
}

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Read `a.b[0].c` from a plain object without ever touching prototypes. */
export function getPath(source: unknown, path: string): unknown {
  if (path === '' || path === '.') return source
  let current: unknown = source
  for (const rawSegment of path.split('.')) {
    if (FORBIDDEN_PATH_KEYS.has(rawSegment)) return undefined
    const segment = rawSegment.trim()
    if (segment === '') return undefined
    const match = /^([^[\]]+)((?:\[\d+\])+)$/.exec(segment)
    if (match) {
      const [, head, indexes] = match
      if (head === undefined || indexes === undefined) return undefined
      if (!isRecord(current) || FORBIDDEN_PATH_KEYS.has(head)) return undefined
      current = current[head]
      for (const indexMatch of indexes.matchAll(/\[(\d+)\]/g)) {
        const index = Number(indexMatch[1])
        if (!Array.isArray(current)) return undefined
        current = current[index]
      }
      continue
    }
    if (!isRecord(current) || FORBIDDEN_PATH_KEYS.has(segment)) return undefined
    current = current[segment]
  }
  return current
}

/** Replace `{{path}}` tokens in a string from a scope object. */
export function interpolate(template: string, scope: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.[\]]+)\s*\}\}/g, (match, path: string) => {
    const value = getPath(scope, path)
    if (value === undefined || value === null) return match
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return stableStringify(value)
  })
}

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`
}

export function asNonEmptyString(value: unknown, field: string, maxLength = 4000): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${field} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (trimmed.length > maxLength) throw new TypeError(`${field} is longer than ${maxLength} characters`)
  return trimmed
}

export function asOptionalString(value: unknown, field: string, maxLength = 4000): string | undefined {
  if (value === undefined || value === null) return undefined
  return asNonEmptyString(value, field, maxLength)
}

export function asStringArray(value: unknown, field: string, maxItems = 100): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array of strings`)
  if (value.length > maxItems) throw new TypeError(`${field} has more than ${maxItems} items`)
  return value.map((item, index) => asNonEmptyString(item, `${field}[${index}]`, 500))
}

export function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be a finite number`)
  }
  return value
}

/** Resolve after `ms`, or reject early when the signal aborts. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = (): void => {
      cleanup()
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Race a promise against a timeout and an abort signal. */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
    if (signal) {
      onAbort = (): void =>
        reject(signal.reason instanceof Error ? signal.reason : new Error(`${label} aborted`))
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  try {
    return await Promise.race([promise, guard])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  }
}

/** Chunk a list (used for bounded MCP tool listings). */
export function take<T>(items: readonly T[], limit: number): T[] {
  if (limit <= 0) return []
  return items.slice(0, limit)
}
