import { activate, cancel, expire, subscriptionFrom, withSubscriptionStatus } from '../domain/billing.js'
import { badRequest } from '../http/errors.js'
import {
  InvalidProviderEventError,
  type PaymentProviderPort,
  type ProviderEvent,
} from '../ports/payment-provider.js'
import type { ApiStore } from '../ports/store.js'

/**
 * `POST /billing-webhook` (A5).
 *
 * Order of checks: signature → parse → provider match → idempotency ledger →
 * apply. Claiming the event and applying it happen in one transaction, so a
 * failure never marks an event as processed (the provider can retry).
 */
export interface BillingDeps {
  readonly store: ApiStore
  readonly payment: PaymentProviderPort
  readonly now: () => number
  readonly newId: () => string
}

export interface BillingWebhookInput {
  readonly rawBody: string
  readonly signature: string | null
  readonly headers: Readonly<Record<string, string>>
}

export interface BillingWebhookResult {
  readonly received: true
  readonly duplicate: boolean
}

export async function handleBillingWebhook(
  deps: BillingDeps,
  input: BillingWebhookInput,
): Promise<BillingWebhookResult> {
  if (!deps.payment.verifySignature(input)) {
    throw badRequest('invalid_signature', 'Webhook signature is missing or invalid.')
  }

  let event: ProviderEvent
  try {
    event = deps.payment.parseEvent(input.rawBody, input.headers)
  } catch (error) {
    if (error instanceof InvalidProviderEventError) throw badRequest('invalid_event', error.message)
    throw error
  }
  if (event.provider !== deps.payment.name) {
    throw badRequest('provider_mismatch', 'Webhook provider does not match the configured adapter.')
  }

  const now = deps.now()
  return deps.store.transaction(async (tx) => {
    const firstDelivery = await tx.claimWebhookEvent({
      provider: event.provider,
      eventId: event.id,
      type: event.type,
      at: now,
    })
    if (!firstDelivery) return { received: true, duplicate: true }

    if (event.type === 'subscription.activated' || event.type === 'subscription.renewed') {
      const account = await tx.findAccountById(event.accountId)
      if (account === null) throw badRequest('unknown_account', 'Webhook references an unknown account.')
      const current = await tx.getEntitlement(event.accountId)
      if (current === null) throw badRequest('unknown_account', 'Webhook references an account without an entitlement.')

      const existing = await tx.findSubscriptionByProviderId(event.provider, event.providerSubscriptionId)
      if (existing !== null && existing.accountId !== event.accountId) {
        throw badRequest('subscription_account_mismatch', 'Webhook subscription belongs to another account.')
      }
      await tx.upsertSubscription(subscriptionFrom(existing, event, deps.newId(), now))
      await tx.saveEntitlement(activate(current, { plan: event.plan, periodEndsAt: event.periodEndsAt, now }))
      return { received: true, duplicate: false }
    }

    // Lifecycle events can arrive before the activation; treat those as a
    // no-op instead of failing forever.
    const byProviderId =
      event.providerSubscriptionId === null
        ? null
        : await tx.findSubscriptionByProviderId(event.provider, event.providerSubscriptionId)
    const subscription =
      byProviderId ?? (event.accountId === null ? null : await tx.findSubscription(event.accountId))
    if (subscription === null) return { received: true, duplicate: false }

    const current = await tx.getEntitlement(subscription.accountId)
    if (current === null) return { received: true, duplicate: false }

    if (event.type === 'subscription.cancelled') {
      await tx.upsertSubscription(withSubscriptionStatus(subscription, 'cancelled', now))
      await tx.saveEntitlement(cancel(current, now))
    } else if (event.type === 'subscription.expired') {
      await tx.upsertSubscription(withSubscriptionStatus(subscription, 'expired', now))
      await tx.saveEntitlement(expire(current, now))
    }
    // payment.failed is recorded for support; access continues to period end.

    return { received: true, duplicate: false }
  })
}
