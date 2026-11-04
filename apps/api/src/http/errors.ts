/** HTTP error with a stable machine code; rendered as the contract `ApiError`. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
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
