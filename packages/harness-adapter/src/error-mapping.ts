import { FatalError, NeedsApprovalError, RetryableError } from '@h1bot/contracts'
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

const RETRYABLE_TYPES = ['network', 'transport', 'timeout', 'overloaded', 'rate', 'busy', 'unavailable', 'server', 'internal', 'invalid-output']
const APPROVAL_TYPES = ['permission', 'approval']

const typeOf = (error: VendorSessionErrorLike | undefined): string =>
  typeof error?.type === 'string' ? error.type.toLowerCase().replaceAll('_', '-') : ''
const statusOf = (error: VendorSessionErrorLike | undefined): number | undefined =>
  typeof error?.status === 'number' && Number.isFinite(error.status) ? error.status : undefined

/** Provider bodies and URLs are untrusted: use fixed reasons, not their text. */
function endpointFailure(error: VendorSessionErrorLike | undefined): { code: string; message: string; needsUser?: true } | undefined {
  const type = typeOf(error)
  const status = statusOf(error)
  if (APPROVAL_TYPES.some((needle) => type.includes(needle))) return undefined
  if ([401, 403, 402].includes(status ?? 0) || type.includes('auth')) {
    return { code: 'model_endpoint_rejected', message: 'Model endpoint rejected the request', needsUser: true }
  }
  if (type.includes('invalid-output')) {
    return { code: 'model_endpoint_invalid_response', message: 'Model endpoint returned an empty or malformed response' }
  }
  if (type.includes('timeout')) return { code: 'model_endpoint_timeout', message: 'Model endpoint timed out' }
  if (status === 429 || type.includes('rate')) {
    return { code: 'model_endpoint_rate_limited', message: 'Model endpoint rate limited the request' }
  }
  if ((status !== undefined && status >= 500 && status < 600) || ['internal', 'overloaded', 'busy', 'unavailable', 'server'].some((needle) => type.includes(needle))) {
    return { code: 'model_endpoint_unavailable', message: 'Model endpoint is unavailable' }
  }
  if (type.includes('network') || type.includes('transport')) {
    return { code: 'model_endpoint_transport', message: 'Model endpoint could not be reached' }
  }
  if (type.startsWith('provider.') || type === 'api') return { code: 'model_endpoint_failed', message: 'Model endpoint failed' }
  return undefined
}

export function classifyVendorError(error: VendorSessionErrorLike | undefined): VendorErrorClass {
  const type = typeOf(error)
  const status = statusOf(error)
  if (APPROVAL_TYPES.some((needle) => type.includes(needle))) return 'needs_approval'
  if ([401, 403, 402].includes(status ?? 0) || type.includes('auth')) return 'fatal'
  if (status === 429 || (status !== undefined && status >= 500 && status < 600)) return 'retryable'
  if (status !== undefined && status >= 400 && status < 500) return 'fatal'
  if (RETRYABLE_TYPES.some((needle) => type.includes(needle))) return 'retryable'
  return 'fatal'
}

/** Safe, redacted text for a vendor error. Never includes the API key. */
export function vendorErrorMessage(error: VendorSessionErrorLike | undefined, secrets: readonly string[] = []): string {
  const endpoint = endpointFailure(error)
  if (endpoint) return endpoint.message
  const message = typeof error?.message === 'string' && error.message.length > 0 ? error.message : 'the harness failed'
  return safeMessage(message, secrets)
}

/** Build the contract error for a classified vendor failure. */
export function toContractError(
  error: VendorSessionErrorLike | undefined,
  secrets: readonly string[] = [],
): FatalError | RetryableError | NeedsApprovalError {
  const endpoint = endpointFailure(error)
  const message = vendorErrorMessage(error, secrets)
  const code = endpoint?.code ?? (typeof error?.type === 'string' ? `harness_${error.type}` : 'harness_error')
  const status = statusOf(error)
  const retryAfterMs = typeof error?.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0
    ? error.retryAfterMs : undefined
  const details = {
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(endpoint?.needsUser ? { needsUser: true } : {}),
  }
  const options = Object.keys(details).length === 0 ? { code } : { code, details }
  const kind = classifyVendorError(error)
  if (kind === 'retryable') return new RetryableError(message, options)
  if (kind === 'needs_approval') return new NeedsApprovalError(message, options)
  return new FatalError(message, options)
}
