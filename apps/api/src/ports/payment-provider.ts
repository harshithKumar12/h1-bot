import type { CheckoutSession, PortalSession } from '@h1bot/contracts'
import type { BillingPlan } from './store.js'

/**
 * Payment-provider adapter port.
 *
 * The API never talks to a provider SDK directly: it verifies a raw webhook
 * body with an adapter and receives a normalised event. `FakePaymentProvider`
 * is the adapter shipped for tests and local runs; a real provider is added by
 * implementing this interface and registering it in `adapters/payment/index.ts`.
 */
export interface SignatureInput {
  readonly rawBody: string
  /** Value of the X-Signature header, or null when absent. */
  readonly signature: string | null
  readonly headers: Readonly<Record<string, string>>
}

export type ProviderEventType =
  | 'subscription.activated'
  | 'subscription.renewed'
  | 'subscription.cancelled'
  | 'subscription.expired'
  | 'payment.failed'

interface ProviderEventBase {
  /** Provider-side event id. Used for idempotency, never generated locally. */
  readonly id: string
  readonly provider: string
}

export interface SubscriptionStartedEvent extends ProviderEventBase {
  readonly type: 'subscription.activated' | 'subscription.renewed'
  readonly accountId: string
  readonly plan: BillingPlan
  readonly providerSubscriptionId: string
  readonly periodEndsAt: number
}

export interface SubscriptionLifecycleEvent extends ProviderEventBase {
  readonly type: 'subscription.cancelled' | 'subscription.expired' | 'payment.failed'
  readonly accountId: string | null
  readonly providerSubscriptionId: string | null
}

export type ProviderEvent = SubscriptionStartedEvent | SubscriptionLifecycleEvent

export interface CheckoutSessionInput {
  readonly accountId: string
  /** Billing contact, so the hosted page can prefill it. */
  readonly email: string
  readonly plan: BillingPlan
}

/** Who the hosted billing portal should open for. */
export interface PortalSessionInput {
  readonly accountId: string
  readonly email: string
}

export interface PaymentProviderPort {
  /** Adapter name; must match the `provider` field on incoming events. */
  readonly name: string
  verifySignature(input: SignatureInput): boolean
  /**
   * Parses a verified raw body. Throws `InvalidProviderEventError` on bad input.
   * Headers are passed through so providers that carry their event id (or
   * signature variant) in a header can honour it.
   */
  parseEvent(rawBody: string, headers?: Readonly<Record<string, string>>): ProviderEvent
  /**
   * Mints a hosted checkout URL for `input.plan`.
   *
   * Local state must not change here: the plan is applied when the provider
   * posts the activation webhook, so an abandoned checkout leaves no trace.
   */
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession>
  /**
   * Mints a hosted billing-portal URL where the account holder can change plan,
   * cancel renewal or update payment details.
   *
   * Like checkout, this writes nothing locally: the provider remains the source
   * of truth, and any change comes back as a webhook.
   */
  createPortalSession(input: PortalSessionInput): Promise<PortalSession>
}

export class InvalidProviderEventError extends Error {
  readonly field: string | null

  constructor(message: string, field: string | null = null) {
    super(message)
    this.name = 'InvalidProviderEventError'
    this.field = field
  }
}
