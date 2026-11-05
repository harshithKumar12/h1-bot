/**
 * Local-server errors carry an HTTP status and a stable machine code. Messages
 * are safe to send to the renderer: callers never put a secret in one.
 */
export class LocalServerError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string, options: { cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'LocalServerError'
    this.status = status
    this.code = code
  }
}

export function badRequest(code: string, message: string): LocalServerError {
  return new LocalServerError(400, code, message)
}

export function notFound(code: string, message: string): LocalServerError {
  return new LocalServerError(404, code, message)
}

export function conflict(code: string, message: string): LocalServerError {
  return new LocalServerError(409, code, message)
}

/** The plan or the cache says new work is not allowed (A7). */
export function planBlocked(code: string, message: string): LocalServerError {
  return new LocalServerError(403, code, message)
}

export function serviceUnavailable(code: string, message: string): LocalServerError {
  return new LocalServerError(503, code, message)
}
