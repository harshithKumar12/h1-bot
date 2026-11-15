/** HTTP error with a stable machine code; rendered as the contract `ApiError`. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** Extra response headers (e.g. `Retry-After`). Never contains secrets. */
  readonly headers: Readonly<Record<string, string>>

  constructor(status: number, code: string, message: string, headers: Readonly<Record<string, string>> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.headers = headers
  }
}

export function badRequest(code: string, message: string): ApiError {
  return new ApiError(400, code, message)
}

export function unauthorized(code = 'unauthorized', message = 'Missing or invalid credentials.'): ApiError {
  return new ApiError(401, code, message)
}

export function notFound(code: string, message: string): ApiError {
  return new ApiError(404, code, message)
}

export function conflict(code: string, message: string): ApiError {
  return new ApiError(409, code, message)
}

export function forbidden(code: string, message: string): ApiError {
  return new ApiError(403, code, message)
}

export function rateLimited(retryAfterMs: number): ApiError {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
  return new ApiError(429, 'rate_limited', 'Too many attempts. Try again shortly.', {
    'retry-after': String(retryAfterSeconds),
  })
}
