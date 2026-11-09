import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { CheckoutSession, PortalSession } from '@h1bot/contracts'
import {
  InvalidProviderEventError,
  type CheckoutSessionInput,
  type PaymentProviderPort,
  type PortalSessionInput,
  type ProviderEvent,
  type SignatureInput,
} from '../../ports/payment-provider.js'
import type { BillingPlan } from '../../ports/store.js'

/**
 * Fake payment provider for tests and local development.
 *
 * - Signature: `X-Signature: sha256=<hex HMAC-SHA256 of the raw body>`.
 * - Body: the contract `BillingWebhookEvent` envelope
 *   `{ id, type, provider, data }` where `data` carries the account and plan.
 * - Checkout: a hosted page under `checkoutBaseUrl` that never contacts a real
 *   provider and expires after `checkoutTtlMs`.
 * - Portal: the same origin and TTL, for changing plan or cancelling.
 *
 * A real adapter (Stripe/Razorpay/...) implements the same port and maps the
 * provider payload; nothing in the API depends on this file's wire format.
 */
export interface FakePaymentProviderOptions {
  readonly secret: string
  readonly name?: string
  readonly checkoutBaseUrl?: string
  readonly checkoutTtlMs?: number
  readonly now?: () => number
  readonly newId?: () => string
}

const DEFAULT_CHECKOUT_BASE_URL = 'https://billing.h1bot.local'
const DEFAULT_CHECKOUT_TTL_MS = 30 * 60 * 1000

const STARTED_TYPES = new Set(['subscription.activated', 'subscription.renewed'])
const LIFECYCLE_TYPES = new Set(['subscription.cancelled', 'subscription.expired', 'payment.failed'])
const BILLING_PLANS = new Set<BillingPlan>(['monthly', 'yearly'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InvalidProviderEventError(`${field} must be a non-empty string`, field)
  }
  return value
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  return requireString(value, field)
}

function requireTimestamp(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new InvalidProviderEventError(`${field} must be a positive integer (epoch ms)`, field)
  }
  return value
}

export class FakePaymentProvider implements PaymentProviderPort {
  readonly name: string
  private readonly secret: string
  private readonly checkoutBaseUrl: string
  private readonly checkoutTtlMs: number
  private readonly now: () => number
  private readonly newId: () => string

  constructor(options: FakePaymentProviderOptions) {
    if (options.secret.trim() === '') throw new Error('FakePaymentProvider requires a webhook secret')
    this.secret = options.secret
    this.name = options.name ?? 'fake'
    this.checkoutBaseUrl = (options.checkoutBaseUrl ?? DEFAULT_CHECKOUT_BASE_URL).replace(/\/+$/, '')
    this.checkoutTtlMs = options.checkoutTtlMs ?? DEFAULT_CHECKOUT_TTL_MS
    this.now = options.now ?? Date.now
    this.newId = options.newId ?? randomUUID
  }

  /** Mints a hosted-checkout URL. The fake page never charges anything. */
  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession> {
    const sessionId = this.newId()
    return {
      url: `${this.checkoutBaseUrl}/checkout/${input.plan}?session=${encodeURIComponent(sessionId)}`,
      expiresAt: this.now() + this.checkoutTtlMs,
    }
  }

  /** Mints a hosted billing-portal URL. The fake page changes nothing. */
  async createPortalSession(input: PortalSessionInput): Promise<PortalSession> {
    const sessionId = this.newId()
    return {
      url: `${this.checkoutBaseUrl}/portal/${encodeURIComponent(input.accountId)}?session=${encodeURIComponent(sessionId)}`,
      expiresAt: this.now() + this.checkoutTtlMs,
    }
  }

  verifySignature(input: SignatureInput): boolean {
    if (input.signature === null) return false
    const provided = input.signature.startsWith('sha256=') ? input.signature.slice('sha256='.length) : input.signature
    if (!/^[a-f0-9]{64}$/i.test(provided)) return false

    const expected = createHmac('sha256', this.secret).update(input.rawBody).digest()
    const actual = Buffer.from(provided, 'hex')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }

  parseEvent(rawBody: string, _headers?: Readonly<Record<string, string>>): ProviderEvent {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      throw new InvalidProviderEventError('Body must be valid JSON')
    }
    if (!isRecord(parsed)) throw new InvalidProviderEventError('Body must be an object')

    const id = requireString(parsed.id, 'id')
    const type = requireString(parsed.type, 'type')
    const provider = parsed.provider === undefined ? this.name : requireString(parsed.provider, 'provider')
    const data = parsed.data === undefined ? {} : parsed.data
    if (!isRecord(data)) throw new InvalidProviderEventError('data must be an object', 'data')

    if (STARTED_TYPES.has(type)) {
      const plan = requireString(data.plan, 'data.plan')
      if (!BILLING_PLANS.has(plan as BillingPlan)) {
        throw new InvalidProviderEventError('data.plan must be monthly or yearly', 'data.plan')
      }
      return {
        id,
        type: type as 'subscription.activated' | 'subscription.renewed',
        provider,
        accountId: requireString(data.accountId, 'data.accountId'),
        plan: plan as BillingPlan,
        providerSubscriptionId: requireString(data.providerSubscriptionId, 'data.providerSubscriptionId'),
        periodEndsAt: requireTimestamp(data.periodEndsAt, 'data.periodEndsAt'),
      }
    }

    if (LIFECYCLE_TYPES.has(type)) {
      return {
        id,
        type: type as 'subscription.cancelled' | 'subscription.expired' | 'payment.failed',
        provider,
        accountId: optionalString(data.accountId, 'data.accountId'),
        providerSubscriptionId: optionalString(data.providerSubscriptionId, 'data.providerSubscriptionId'),
      }
    }

    throw new InvalidProviderEventError(`Unsupported event type: ${type}`, 'type')
  }
}
