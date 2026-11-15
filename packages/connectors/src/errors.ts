export const CONNECTOR_ERROR_CODES = [
  'feature_disabled',
  'invalid_config',
  'invalid_connector',
  'scope_denied',
  'tool_denied',
  'rate_limited',
  'connector_unavailable',
  'connector_failed',
  'unknown_nudge',
  'no_action',
  'action_not_allowed',
  'approval_unavailable',
  'action_executor_missing',
] as const

export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number]

/**
 * A typed failure. `details` carries only non-secret routing fields (ids,
 * timestamps, tier names); no payload, URL, header or secret may ever be put
 * here, because callers log the details line.
 */
export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode
  readonly details: Readonly<Record<string, string | number | boolean>>

  constructor(
    code: ConnectorErrorCode,
    message: string,
    details: Readonly<Record<string, string | number | boolean>> = {},
  ) {
    super(message)
    this.name = 'ConnectorError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

/** A short, safe label for an unknown failure; never its message. */
export function failureLabel(error: unknown): string {
  if (error instanceof ConnectorError) return error.code
  const name = error instanceof Error ? error.name : typeof error
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'Error'
}
