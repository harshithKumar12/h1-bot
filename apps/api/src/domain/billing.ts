import type { EntitlementRecord, SubscriptionRecord } from '../ports/store.js'
import type { ProviderEvent } from '../ports/payment-provider.js'

/**
 * Pure state transitions driven by billing events. Keeping them pure makes the
 * "renew / cancel / expire" rules testable without a database.
 * Expiry never deletes anything: it only flips the status the desktop checks.
 */

export function activate(
  current: EntitlementRecord,
  input: { plan: 'monthly' | 'yearly'; periodEndsAt: number; now: number },
): EntitlementRecord {
  return {
    ...current,
    plan: input.plan,
    status: 'active',
    periodEndsAt: input.periodEndsAt,
    updatedAt: input.now,
  }
}

export function cancel(current: EntitlementRecord, now: number): EntitlementRecord {
  return { ...current, status: 'cancelled', updatedAt: now }
}

export function expire(current: EntitlementRecord, now: number): EntitlementRecord {
  return { ...current, status: 'expired', updatedAt: now }
}

export function subscriptionFrom(
  existing: SubscriptionRecord | null,
  event: Extract<ProviderEvent, { type: 'subscription.activated' | 'subscription.renewed' }>,
  newId: string,
  now: number,
): SubscriptionRecord {
  return {
    id: existing?.id ?? newId,
    accountId: event.accountId,
    plan: event.plan,
    status: 'active',
    provider: event.provider,
    providerSubscriptionId: event.providerSubscriptionId,
    currentPeriodEnd: event.periodEndsAt,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
}

export function withSubscriptionStatus(
  current: SubscriptionRecord,
  status: 'cancelled' | 'expired',
  now: number,
): SubscriptionRecord {
  return { ...current, status, updatedAt: now }
}
