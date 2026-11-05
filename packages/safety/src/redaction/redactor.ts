import type { EventEnvelope } from '@h1bot/contracts'

/**
 * Secrets that must never reach logs, events, the UI or crash reports
 * (checklist P15). Two layers: exact values registered by the secret store and
 * well-known credential shapes. Pattern redaction is best-effort; registered
 * values are authoritative.
 */
const PLACEHOLDER = '[redacted]'
const MAX_TEXT = 1_000_000
const MAX_REGISTERED = 256
const MAX_VALUE_LENGTH = 8192

interface RedactionPattern {
  readonly name: string
  readonly pattern: RegExp
  readonly replacement: string
}

const PATTERNS: readonly RedactionPattern[] = Object.freeze([
  {
    name: 'pem-private-key',
    pattern: /-----BEGIN[ A-Z]*PRIVATE KEY-----[\s\S]*?-----END[ A-Z]*PRIVATE KEY-----/g,
    replacement: '[redacted:private-key]',
  },
  {
    name: 'json-secret-field',
    pattern:
      /("(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|bearer[_-]?token|token|secret|client[_-]?secret|password|passwd|authorization|cookie|private[_-]?key)"\s*:\s*")([^"]*)(")/gi,
    replacement: '$1[redacted]$3',
  },
  {
    name: 'bearer-token',
    pattern: /\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replacement: '$1[redacted]',
  },
  {
    name: 'anthropic-key',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[redacted:api-key]',
  },
  {
    name: 'openai-key',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[redacted:api-key]',
  },
  {
    name: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[redacted:github-token]',
  },
  {
    name: 'github-fine-grained',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[redacted:github-token]',
  },
  {
    name: 'aws-access-key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: '[redacted:aws-key]',
  },
  {
    name: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: '[redacted:google-key]',
  },
  {
    name: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: '[redacted:slack-token]',
  },
  {
    name: 'stripe-key',
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{10,}\b/g,
    replacement: '[redacted:stripe-key]',
  },
  {
    name: 'nvidia-key',
    pattern: /\bnvapi-[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[redacted:api-key]',
  },
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[redacted:jwt]',
  },
  {
    name: 'h1bot-launch-token',
    pattern: /\bh1b_[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[redacted:launch-token]',
  },
  {
    name: 'url-credential',
    pattern: /([?&](?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|key|password)=)([^&\s#]+)/gi,
    replacement: '$1[redacted]',
  },
  {
    name: 'assignment-secret',
    pattern:
      /\b((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd)\b\s*[:=]\s*)(["']?)([^\s"',;]{6,})/gi,
    replacement: '$1$2[redacted]',
  },
])

const SENSITIVE_KEY =
  /(?:api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|bearer[-_]?token|auth(?:orization)?|cookie|credential|client[-_]?secret|private[-_]?key|passw(?:or)?d|^token$|[-_.]token$|^secret$|[-_.]secret$)/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export interface RedactorOptions {
  /** Values shorter than this are not registered (avoids mangling real text). */
  readonly minRegisteredLength?: number
}

export class Redactor {
  private readonly minRegisteredLength: number
  private readonly registered = new Map<string, string>()
  private sortedSecrets: string[] | null = null

  constructor(options: RedactorOptions = {}) {
    this.minRegisteredLength = options.minRegisteredLength ?? 8
  }

  /**
   * Remember a secret value so every later redaction removes it exactly. The
   * value is kept in memory only and never exported or logged.
   */
  registerSecret(source: string, value: unknown): void {
    if (typeof value !== 'string') return
    if (value.length < this.minRegisteredLength || value.length > MAX_VALUE_LENGTH) return
    if (value === PLACEHOLDER) return
    if (this.registered.has(value)) {
      this.registered.delete(value)
    }
    if (this.registered.size >= MAX_REGISTERED) {
      const oldest = this.registered.keys().next()
      if (!oldest.done) this.registered.delete(oldest.value)
    }
    this.registered.set(value, source.slice(0, 120))
    this.sortedSecrets = null
  }

  /** Number of values currently remembered (names/count only, never values). */
  get registeredCount(): number {
    return this.registered.size
  }

  private secretsByLength(): string[] {
    if (this.sortedSecrets === null) {
      this.sortedSecrets = [...this.registered.keys()].toSorted((a, b) => b.length - a.length)
    }
    return this.sortedSecrets
  }

  redactText(text: string): string {
    if (typeof text !== 'string' || text.length === 0) return text
    const input = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text
    let out = input
    for (const secret of this.secretsByLength()) {
      if (out.includes(secret)) out = out.split(secret).join(PLACEHOLDER)
    }
    for (const item of PATTERNS) {
      out = out.replace(item.pattern, item.replacement)
    }
    if (text.length > MAX_TEXT) out += '\n[truncated]'
    return out
  }

  redactUrl(raw: string): string {
    if (typeof raw !== 'string' || raw.length === 0) return raw
    try {
      const url = new URL(raw)
      if (url.username) url.username = PLACEHOLDER
      if (url.password) url.password = PLACEHOLDER
      // Snapshot first: `set()` mutates the iterator we are walking.
      for (const [key, value] of Array.from(url.searchParams.entries())) {
        if (SENSITIVE_KEY.test(key) || key.toLowerCase() === 'key' || key.toLowerCase() === 'token') {
          url.searchParams.set(key, PLACEHOLDER)
        } else {
          const redacted = this.redactText(value)
          if (redacted !== value) url.searchParams.set(key, redacted)
        }
      }
      if (url.hash) {
        const hash = url.hash.slice(1)
        const redactedHash = this.redactText(hash)
        if (redactedHash !== hash) url.hash = redactedHash
      }
      return this.redactText(url.toString())
    } catch {
      return this.redactText(raw)
    }
  }

  redactHeaders(
    headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  ): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) continue
      const lower = name.toLowerCase()
      if (SENSITIVE_KEY.test(lower) || lower === 'set-cookie' || lower === 'proxy-authorization') {
        out[lower] = PLACEHOLDER
        continue
      }
      out[lower] =
        typeof value === 'string'
          ? this.redactText(value)
          : value.map((item) => this.redactText(String(item))).join(', ')
    }
    return out
  }

  /** Deep, non-mutating redaction. Keys are preserved, values are scrubbed. */
  redact(value: unknown): unknown {
    return this.deep(value, 0, new Set<object>())
  }

  redactError(error: unknown): Record<string, unknown> {
    if (error instanceof Error) {
      const out: Record<string, unknown> = {
        name: error.name,
        message: this.redactText(error.message),
      }
      if (typeof error.stack === 'string') out.stack = this.redactText(error.stack)
      const maybe = error as Error & { code?: unknown; kind?: unknown; details?: unknown }
      if (typeof maybe.code === 'string') out.code = this.redactText(maybe.code)
      if (typeof maybe.kind === 'string') out.kind = this.redactText(maybe.kind)
      if (maybe.details !== undefined) out.details = this.redact(maybe.details)
      return out
    }
    return { message: this.redactText(String(error)) }
  }

  private deep(value: unknown, depth: number, seen: Set<object>): unknown {
    if (depth > 8) return '[truncated]'
    if (value === null) return null
    switch (typeof value) {
      case 'string':
        return this.redactText(value)
      case 'number':
      case 'boolean':
      case 'bigint':
        return value
      case 'undefined':
        return undefined
      case 'function':
        return '[function]'
      case 'symbol':
        return '[symbol]'
      default:
        break
    }
    const object = value as object
    if (seen.has(object)) return '[circular]'
    if (object instanceof Date) return object.toISOString()
    if (object instanceof Uint8Array) return `[bytes:${object.byteLength}]`
    if (object instanceof Error) return this.redactError(object)
    if (object instanceof Map) {
      if (seen.has(object)) return '[circular]'
      seen.add(object)
      try {
        const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
        for (const [key, item] of object.entries()) {
          Object.defineProperty(out, String(key), {
            value: this.deep(item, depth + 1, seen),
            enumerable: true,
            configurable: true,
            writable: true,
          })
        }
        return out
      } finally {
        seen.delete(object)
      }
    }
    if (object instanceof Set) {
      seen.add(object)
      try {
        return [...object].map((item) => this.deep(item, depth + 1, seen))
      } finally {
        seen.delete(object)
      }
    }
    seen.add(object)
    try {
      if (Array.isArray(object)) {
        return object.map((item) => this.deep(item, depth + 1, seen))
      }
      const source = object as Record<string, unknown>
      const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
      for (const key of Object.keys(source)) {
        const item = source[key]
        let redacted: unknown
        if (SENSITIVE_KEY.test(key) && typeof item === 'string') {
          redacted = PLACEHOLDER
        } else {
          redacted = this.deep(item, depth + 1, seen)
        }
        Object.defineProperty(out, key, {
          value: redacted,
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
      return out
    } finally {
      seen.delete(object)
    }
  }
}

export function redactEventEnvelope<T>(
  envelope: EventEnvelope<T>,
  redactor: Redactor,
): EventEnvelope<unknown> {
  return Object.freeze({
    ...envelope,
    payload: redactor.redact(envelope.payload),
  })
}

export interface RedactedLogger {
  debug(message: string, data?: unknown): void
  info(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
  error(message: string, data?: unknown): void
}

export type LogSink = (level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown) => void

/** Logger wrapper that scrubs the message and any attached data first. */
export function createRedactedLogger(redactor: Redactor, sink: LogSink): RedactedLogger {
  const emit =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (message: string, data?: unknown): void => {
      try {
        sink(
          level,
          redactor.redactText(String(message)),
          data === undefined ? undefined : redactor.redact(data),
        )
      } catch {
        // Logging must never throw into the caller.
      }
    }
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') }
}

export { PLACEHOLDER as REDACTION_PLACEHOLDER }
