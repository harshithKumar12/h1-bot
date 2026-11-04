/**
 * Secret redaction. Every error string the adapter surfaces passes through
 * this so a provider key can never reach logs, events or the UI (P15).
 */
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const API_KEY_FIELD = /\b(api[_-]?key|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]+/gi
const COMMON_KEY = /\b(sk-[A-Za-z0-9._-]{8,}|sk_live_[A-Za-z0-9._-]{8,})/g

export function redact(text: string, secrets: readonly string[] = []): string {
  let result = text
  for (const secret of secrets) {
    if (!secret) continue
    result = result.split(secret).join('[redacted]')
  }
  return result.replace(BEARER, 'Bearer [redacted]').replace(API_KEY_FIELD, '$1=[redacted]').replace(COMMON_KEY, '[redacted]')
}

/** Human-readable, redacted message for an unknown thrown value. */
export function safeMessage(error: unknown, secrets: readonly string[] = []): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'
  return redact(raw, secrets)
}

/** Turn any thrown value into a redacted Error without attaching the original value. */
export function safeError(error: unknown, secrets: readonly string[] = []): Error {
  const wrapped = new Error(safeMessage(error, secrets))
  if (error instanceof Error && error.name) wrapped.name = error.name
  return wrapped
}
