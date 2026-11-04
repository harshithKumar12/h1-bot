import { FatalError, RetryableError } from '@h1bot/contracts'
import { safeMessage } from './redact.js'

/**
 * Vendor session errors are plain `{ type, message, status?, retryAfterMs? }`
 * objects. Map them to the three contract error classes (R9) so the durable
 * runner knows whether to retry, ask a human, or stop.
 */
export interface VendorSessionErrorLike {
  readonly type?: unknown
  readonly message?: unknown
  readonly status?: unknown
  readonly retryAfterMs?: unknown
}

export type VendorErrorClass = 'retryable' | 'needs_approval' | 'fatal'

const RETRYABLE_TYPES = ['network', 'timeout', 'overloaded', 'rate', 'busy', 'unavailable', 'server']
const APPROVAL_TYPES = ['permission', 'approval']

export function classifyVendorError(error: VendorSessionErrorLike | undefined): VendorErrorClass {
  const type = typeof error?.type === 'string' ? error.type.toLowerCase() : ''
  const status = typeof error?.status === 'number' ? error.status : undefined
  if (status === 429 || (status !== undefined && status >= 500)) return 'retryable'
  if (RETRYABLE_TYPES.some((needle) => type.includes(needle))) return 'retryable'
  if (APPROVAL_TYPES.some((needle) => type.includes(needle))) return 'needs_approval'
  return 'fatal'
}

/** Safe, redacted text for a vendor error. Never includes the API key. */
export function vendorErrorMessage(error: VendorSessionErrorLike | undefined, secrets: readonly string[] = []): string {
  const message = typeof error?.message === 'string' && error.message.length > 0 ? error.message : 'the harness failed'
  return safeMessage(message, secrets)
}

/** Build the contract error for a classified vendor failure. */
export function toContractError(
  error: VendorSessionErrorLike | undefined,
  secrets: readonly string[] = [],
): FatalError | RetryableError {
  const message = vendorErrorMessage(error, secrets)
  const code = typeof error?.type === 'string' ? `harness_${error.type}` : 'harness_error'
  const status = typeof error?.status === 'number' ? error.status : undefined
  const retryAfterMs = typeof error?.retryAfterMs === 'number' ? error.retryAfterMs : undefined
  const details = status === undefined && retryAfterMs === undefined ? undefined : { status, retryAfterMs }
  return classifyVendorError(error) === 'retryable'
    ? new RetryableError(message, details === undefined ? { code } : { code, details })
    : new FatalError(message, details === undefined ? { code } : { code, details })
}
