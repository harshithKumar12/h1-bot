import { randomUUID } from 'node:crypto'

/** What POST /devices/pairing-codes returns. */
export interface PairingCode {
  readonly code: string
  readonly expiresAt: number
}

export interface PairingOptions {
  /** Clock, in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number
  /** How long a code stays redeemable. Defaults to 10 minutes. */
  readonly ttlMs?: number
  /** Code generator, for deterministic tests. */
  readonly generate?: () => string
}

/**
 * In-memory double for the pairing-code endpoint: mints single-use codes and
 * rejects unknown, used or expired ones. It holds no account state, so it
 * covers the code lifecycle only; the account attachment lives in the API.
 */
export class InMemoryPairing {
  private readonly expires = new Map<string, number>()
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly generate: () => string

  constructor(options: PairingOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.ttlMs = options.ttlMs ?? 10 * 60 * 1000
    this.generate =
      options.generate ?? (() => randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase())
  }

  async create(): Promise<PairingCode> {
    let code = this.generate()
    for (let n = 2; this.expires.has(code); n++) code = `${this.generate()}-${n}`
    const expiresAt = this.now() + this.ttlMs
    this.expires.set(code, expiresAt)
    return { code, expiresAt }
  }

  /** Redeems a code exactly once. False for unknown, already-used or expired codes. */
  async consume(code: string): Promise<boolean> {
    const expiresAt = this.expires.get(code)
    if (expiresAt === undefined) return false
    this.expires.delete(code)
    return this.now() < expiresAt
  }
}
