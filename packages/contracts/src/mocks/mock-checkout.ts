/** What POST /billing/checkout-sessions accepts. */
export type CheckoutPlan = 'monthly' | 'yearly'

/** What POST /billing/checkout-sessions returns. */
export interface CheckoutSession {
  readonly url: string
  readonly expiresAt: number
}

/** What POST /billing/portal-sessions returns. */
export interface PortalSession {
  readonly url: string
  readonly expiresAt: number
}

export interface CheckoutOptions {
  /** Clock, in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number
  /** How long the hosted checkout stays valid. Defaults to 30 minutes. */
  readonly ttlMs?: number
  /** Origin of the hosted billing page. */
  readonly baseUrl?: string
}

/**
 * In-memory double for the hosted billing operations: checkout sessions and the
 * payment provider's portal. It mints places to send the browser; it never
 * talks to the provider.
 */
export class InMemoryCheckout {
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly baseUrl: string
  private sequence = 0

  constructor(options: CheckoutOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000
    this.baseUrl = (options.baseUrl ?? 'https://billing.h1bot.local').replace(/\/$/, '')
  }

  async create(plan: CheckoutPlan): Promise<CheckoutSession> {
    this.sequence += 1
    return {
      url: `${this.baseUrl}/checkout/${plan}-${this.sequence}`,
      expiresAt: this.now() + this.ttlMs,
    }
  }

  async createPortal(): Promise<PortalSession> {
    this.sequence += 1
    return {
      url: `${this.baseUrl}/portal/${this.sequence}`,
      expiresAt: this.now() + this.ttlMs,
    }
  }
}
