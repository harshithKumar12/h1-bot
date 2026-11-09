import { createHmac, timingSafeEqual } from 'node:crypto'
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
 * Razorpay adapter (DECISIONS (2) — INR-native for the ₹299/₹2599 plans).
 *
 * - Webhook signature: `X-Razorpay-Signature` is HMAC-SHA256 hex of the raw
 *   body, keyed by the webhook secret. Razorpay does not send an `X-Signature`
 *   header, so `verifySignature` reads the provider header from `headers`.
 * - Checkout: `POST /v1/subscriptions` returns a hosted `short_url`. The plan
 *   comes from env (`H1BOT_RAZORPAY_MONTHLY_PLAN_ID` / `..._YEARLY_PLAN_ID`);
 *   the API key id/secret and webhook secret come from env only. `notes`
 *   carries `accountId` and `plan` back in every webhook so we can resolve
 *   the account and plan without cross-referencing Razorpay's dashboard.
 * - Portal: Razorpay has no hosted billing portal, so the API uses a configured
 *   portal URL (`H1BOT_RAZORPAY_PORTAL_URL`) when one is set and fails honestly
 *   otherwise; changes to the subscription still arrive as webhooks.
 */
export interface RazorpayPaymentProviderOptions {
  readonly keyId: string
  readonly keySecret: string
  readonly webhookSecret: string
  readonly monthlyPlanId: string
  readonly yearlyPlanId: string
  readonly portalUrl: string | null
  /** Razorpay API base, overridable for tests against a local fake. */
  readonly apiBaseUrl?: string
  readonly checkoutTtlMs?: number
  readonly now?: () => number
  readonly fetchImpl?: typeof fetch
}

const DEFAULT_API_BASE = 'https://api.razorpay.com'
const DEFAULT_CHECKOUT_TTL_MS = 30 * 60 * 1000

const BILLING_PLANS = new Set<BillingPlan>(['monthly', 'yearly'])

const EVENT_MAP: Readonly<Record<string, ProviderEvent['type']>> = {
  'subscription.activated': 'subscription.activated',
  'subscription.charged': 'subscription.renewed',
  'subscription.cancelled': 'subscription.cancelled',
  'subscription.expired': 'subscription.expired',
  'payment.failed': 'payment.failed',
}

/** Razorpay amounts are integer minor units; every event time is epoch seconds. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function headerOf(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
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

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new InvalidProviderEventError(`${field} must be an object`, field)
  return value
}

export class RazorpayPaymentProvider implements PaymentProviderPort {
  readonly name = 'razorpay'

  private readonly keyId: string
  private readonly keySecret: string
  private readonly webhookSecret: string
  private readonly planIds: Readonly<Record<BillingPlan, string>>
  private readonly portalUrl: string | null
  private readonly apiBaseUrl: string
  private readonly checkoutTtlMs: number
  private readonly now: () => number
  private readonly fetchImpl: typeof fetch

  constructor(options: RazorpayPaymentProviderOptions) {
    if (options.keyId.trim() === '' || options.keySecret.trim() === '') {
      throw new Error('RazorpayPaymentProvider requires key id and key secret')
    }
    if (options.webhookSecret.trim() === '') throw new Error('RazorpayPaymentProvider requires a webhook secret')
    for (const plan of ['monthly', 'yearly'] as const) {
      if (options[`${plan}PlanId`].trim() === '') {
        throw new Error(`RazorpayPaymentProvider requires a plan id for ${plan}`)
      }
    }
    this.keyId = options.keyId
    this.keySecret = options.keySecret
    this.webhookSecret = options.webhookSecret
    this.planIds = { monthly: options.monthlyPlanId, yearly: options.yearlyPlanId }
    this.portalUrl = options.portalUrl === null ? null : options.portalUrl.trim() === '' ? null : options.portalUrl.trim()
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '')
    this.checkoutTtlMs = options.checkoutTtlMs ?? DEFAULT_CHECKOUT_TTL_MS
    this.now = options.now ?? Date.now
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  verifySignature(input: SignatureInput): boolean {
    // Razorpay signs with `X-Razorpay-Signature`; the shared `X-Signature`
    // passed by the generic route is not used here.
    const provided = headerOf(input.headers, 'x-razorpay-signature') ?? input.signature
    if (provided === null || provided === undefined) return false
    if (!/^[a-f0-9]{64}$/i.test(provided)) return false

    const expected = createHmac('sha256', this.webhookSecret).update(input.rawBody).digest()
    const actual = Buffer.from(provided, 'hex')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }

  parseEvent(rawBody: string, headers: Readonly<Record<string, string>> = {}): ProviderEvent {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      throw new InvalidProviderEventError('Body must be valid JSON')
    }
    if (!isRecord(parsed)) throw new InvalidProviderEventError('Body must be an object')

    const eventType = requireString(parsed.event, 'event')
    const type = EVENT_MAP[eventType]
    if (type === undefined) {
      throw new InvalidProviderEventError(`Unsupported Razorpay event: ${eventType}`, 'event')
    }
    // Idempotency keyed by the provider event id; Razorpay sends it as a header.
    const id = optionalString(headerOf(headers, 'x-razorpay-event-id'), 'x-razorpay-event-id') ?? requireString(parsed.id, 'id')

    const payload = parsed.payload === undefined ? {} : requireRecord(parsed.payload, 'payload')
    const notes =
      isRecord(payload.subscription) && isRecord(payload.subscription.entity) && isRecord(payload.subscription.entity.notes)
        ? payload.subscription.entity.notes
        : isRecord(payload.payment) && isRecord(payload.payment.entity) && isRecord(payload.payment.entity.notes)
          ? payload.payment.entity.notes
          : {}

    const subscription =
      isRecord(payload.subscription) && isRecord(payload.subscription.entity)
        ? payload.subscription.entity
        : isRecord(payload.payment) && isRecord(payload.payment.entity) && isRecord(payload.payment.entity.subscription)
          ? payload.payment.entity.subscription
          : {}

    const providerSubscriptionId = optionalString(subscription.id, 'subscription.id')
    const accountId = optionalString(notes.accountId, 'notes.accountId')

    if (type === 'subscription.activated' || type === 'subscription.renewed') {
      const rawPlan = optionalString(notes.plan, 'notes.plan')
      const planId = subscription.plan_id
      const plan = this.planFor(planId, rawPlan)
      if (plan === null) throw new InvalidProviderEventError('subscription plan is not configured', 'subscription.plan_id')
      const currentEnd = subscription.current_end
      if (typeof currentEnd !== 'number' || currentEnd <= 0) {
        throw new InvalidProviderEventError('subscription.current_end must be a positive epoch seconds', 'subscription.current_end')
      }
      return {
        id,
        type,
        provider: this.name,
        accountId: requireString(accountId, 'notes.accountId'),
        plan,
        providerSubscriptionId: requireString(providerSubscriptionId, 'subscription.id'),
        periodEndsAt: currentEnd * 1000,
      }
    }

    return {
      id,
      type,
      provider: this.name,
      accountId,
      providerSubscriptionId,
    }
  }

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession> {
    const planId = this.planIds[input.plan]
    const response = await this.fetchImpl(`${this.apiBaseUrl}/v1/subscriptions`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        plan_id: planId,
        total_count: input.plan === 'monthly' ? 120 : 10,
        quantity: 1,
        customer_notify: 1,
        notes: { accountId: input.accountId, plan: input.plan, email: input.email },
      }),
    })
    if (!response.ok) {
      throw new Error(`Razorpay subscription creation failed (HTTP ${response.status})`)
    }
    const body = (await response.json()) as unknown
    const subscription = requireCheckoutRecord(body)
    const shortUrl = optionalString(subscription.short_url, 'short_url')
    if (shortUrl === null) throw new Error('Razorpay subscription created without a hosted checkout URL')
    return { url: shortUrl, expiresAt: this.now() + this.checkoutTtlMs }
  }

  async createPortalSession(_input: PortalSessionInput): Promise<PortalSession> {
    if (this.portalUrl === null) {
      throw new Error('No Razorpay billing portal is configured (set H1BOT_RAZORPAY_PORTAL_URL)')
    }
    return { url: this.portalUrl, expiresAt: this.now() + this.checkoutTtlMs }
  }

  private planFor(planId: unknown, fallback: string | null): BillingPlan | null {
    if (typeof planId === 'string') {
      if (planId === this.planIds.monthly) return 'monthly'
      if (planId === this.planIds.yearly) return 'yearly'
    }
    if (fallback !== null && BILLING_PLANS.has(fallback as BillingPlan)) return fallback as BillingPlan
    return null
  }
}

function requireCheckoutRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Razorpay returned a non-object response')
  return value
}
