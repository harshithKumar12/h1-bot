import { ConnectorError } from './errors.js'
import type { ConnectorSource } from './types.js'
import { requirePositiveInteger } from './util.js'

/**
 * Canonical Google OAuth scope strings. A connector may declare a subset of the
 * read-only scope for its source and nothing else. There is no write scope in
 * this package, so a connector cannot ask for one by configuration.
 */
export const READ_ONLY_SCOPES: Readonly<Record<ConnectorSource, readonly string[]>> = Object.freeze({
  gmail: Object.freeze(['https://www.googleapis.com/auth/gmail.readonly']),
  calendar: Object.freeze(['https://www.googleapis.com/auth/calendar.readonly']),
})

/**
 * The only MCP tool names the loop will call. The list is an allow-list, not a
 * default: swapping `gmail_list_messages` for `gmail_send_message` is refused
 * before any call leaves the process.
 */
export const READ_TOOLS: Readonly<Record<ConnectorSource, readonly string[]>> = Object.freeze({
  gmail: Object.freeze(['gmail_list_messages']),
  calendar: Object.freeze(['calendar_list_events']),
})

export const DEFAULT_TOOLS: Readonly<Record<ConnectorSource, string>> = Object.freeze({
  gmail: 'gmail_list_messages',
  calendar: 'calendar_list_events',
})

export interface RateLimitPolicy {
  /** Calls allowed inside one fixed window. */
  readonly calls: number
  readonly windowMs: number
  /** Minimum gap between two calls for the same connector. */
  readonly minIntervalMs: number
}

/** A per-connector configuration can never exceed this. */
export const RATE_LIMIT_CEILING: Readonly<Record<ConnectorSource, RateLimitPolicy>> = Object.freeze({
  gmail: Object.freeze({ calls: 30, windowMs: 60_000, minIntervalMs: 1_000 }),
  calendar: Object.freeze({ calls: 30, windowMs: 60_000, minIntervalMs: 1_000 }),
})

/** Conservative shipped default; quiet by design for a background loop. */
export const DEFAULT_RATE_LIMITS: Readonly<Record<ConnectorSource, RateLimitPolicy>> = Object.freeze({
  gmail: Object.freeze({ calls: 6, windowMs: 60_000, minIntervalMs: 5_000 }),
  calendar: Object.freeze({ calls: 6, windowMs: 60_000, minIntervalMs: 5_000 }),
})

const MIN_WINDOW_MS = 1_000

export function resolveRateLimit(
  source: ConnectorSource,
  override: Partial<RateLimitPolicy> = {},
): RateLimitPolicy {
  const ceiling = RATE_LIMIT_CEILING[source]
  const base = DEFAULT_RATE_LIMITS[source]
  const calls = override.calls ?? base.calls
  const windowMs = override.windowMs ?? base.windowMs
  const minIntervalMs = override.minIntervalMs ?? base.minIntervalMs

  requirePositiveInteger(calls, 'rateLimit.calls')
  requirePositiveInteger(windowMs, 'rateLimit.windowMs')
  if (!Number.isInteger(minIntervalMs) || minIntervalMs < 0) {
    throw new ConnectorError('invalid_config', 'rateLimit.minIntervalMs must be a non-negative integer')
  }
  if (calls > ceiling.calls) {
    throw new ConnectorError('invalid_config', 'rateLimit.calls is above the per-connector ceiling', {
      calls,
      ceiling: ceiling.calls,
    })
  }
  if (windowMs < MIN_WINDOW_MS) {
    throw new ConnectorError('invalid_config', `rateLimit.windowMs must be at least ${MIN_WINDOW_MS}`)
  }
  if (minIntervalMs > windowMs) {
    throw new ConnectorError('invalid_config', 'rateLimit.minIntervalMs cannot exceed windowMs')
  }
  return Object.freeze({ calls, windowMs, minIntervalMs })
}

/**
 * Validate a connector's declared scopes. Called on registration, before the
 * connector is ever polled: a connector that asks for anything outside the
 * read-only allow-list is never registered.
 */
export function assertReadOnlyScopes(
  source: ConnectorSource,
  scopes: readonly string[],
): readonly string[] {
  const allowed = READ_ONLY_SCOPES[source]
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ConnectorError('scope_denied', 'A connector must declare at least one read-only scope', {
      source,
    })
  }
  const unique: string[] = []
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !allowed.includes(scope)) {
      throw new ConnectorError('scope_denied', 'Connector scope is outside the read-only allow-list', {
        source,
        scope: typeof scope === 'string' ? scope.slice(0, 120) : typeof scope,
      })
    }
    if (!unique.includes(scope)) unique.push(scope)
  }
  return Object.freeze(unique)
}

export function assertReadTool(source: ConnectorSource, tool: string): string {
  if (!READ_TOOLS[source].includes(tool)) {
    throw new ConnectorError('tool_denied', 'Connector tool is outside the read-only allow-list', {
      source,
      tool: tool.slice(0, 120),
    })
  }
  return tool
}

export function resolveTool(source: ConnectorSource, override?: string): string {
  return assertReadTool(source, override ?? DEFAULT_TOOLS[source])
}
