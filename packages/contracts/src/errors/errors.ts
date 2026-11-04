/**
 * Three error classes drive retry/approval/fatal handling everywhere
 * (checklist R9). Adapters must classify provider/tool failures into one of
 * these so the durable runner knows what to do next.
 */
export type ErrorKind = 'retryable' | 'needs_approval' | 'fatal'

export interface H1BotErrorOptions {
  /** Stable machine code, e.g. `provider_busy`, `key_rejected`. */
  readonly code?: string
  readonly cause?: unknown
  /** Structured context safe to show in diagnostics (never secrets). */
  readonly details?: unknown
}

export class H1BotError extends Error {
  readonly kind: ErrorKind
  readonly code: string
  readonly details?: unknown

  constructor(kind: ErrorKind, message: string, options: H1BotErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'H1BotError'
    this.kind = kind
    this.code = options.code ?? kind
    this.details = options.details
  }
}

/** Transient: provider busy, rate limit, network blip. Runner may retry with caps. */
export class RetryableError extends H1BotError {
  constructor(message: string, options: H1BotErrorOptions = {}) {
    super('retryable', message, options)
    this.name = 'RetryableError'
  }
}

/** Blocked until a human decides. Runner moves the task to `waiting_approval`. */
export class NeedsApprovalError extends H1BotError {
  constructor(message: string, options: H1BotErrorOptions = {}) {
    super('needs_approval', message, options)
    this.name = 'NeedsApprovalError'
  }
}

/** Unrecoverable for this attempt: bad key, illegal state, missing workspace. */
export class FatalError extends H1BotError {
  constructor(message: string, options: H1BotErrorOptions = {}) {
    super('fatal', message, options)
    this.name = 'FatalError'
  }
}

export function isH1BotError(error: unknown): error is H1BotError {
  return error instanceof H1BotError
}

export function isRetryable(error: unknown): boolean {
  return isH1BotError(error) && error.kind === 'retryable'
}

export function needsApproval(error: unknown): boolean {
  return isH1BotError(error) && error.kind === 'needs_approval'
}

/** Anything not one of ours is treated as fatal (fail closed, never loop forever). */
export function classify(error: unknown): ErrorKind {
  return isH1BotError(error) ? error.kind : 'fatal'
}
