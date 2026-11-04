import type { CheckoutSession, PortalSession } from '@h1bot/contracts'
import { badRequest } from '../http/errors.js'
import type { PaymentProviderPort } from '../ports/payment-provider.js'
import type { ApiStore, BillingPlan } from '../ports/store.js'

/**
 * `POST /billing/checkout-sessions`.
 *
 * Only the two paid plans can be bought. The URL comes from the payment-provider
 * adapter and nothing is written locally: the plan is applied when the provider
 * posts its activation webhook, so an abandoned checkout leaves no trace and a
 * trial converts exactly once (the webhook activates the existing account).
 */
export interface CheckoutDeps {
  readonly store: ApiStore
  readonly payment: PaymentProviderPort
}

const CHECKOUT_PLANS = new Set<BillingPlan>(['monthly', 'yearly'])

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_body', 'Request body must be an object.')
  }
  return value as Record<string, unknown>
}

export async function createCheckoutSession(
  deps: CheckoutDeps,
  accountId: string,
  body: unknown,
): Promise<CheckoutSession> {
  const input = asRecord(body)
  const plan = input.plan
  if (typeof plan !== 'string' || !CHECKOUT_PLANS.has(plan as BillingPlan)) {
    throw badRequest('invalid_plan', 'Choose the monthly or yearly plan.')
  }

  const account = await deps.store.findAccountById(accountId)
  if (account === null) throw new Error(`Authenticated account ${accountId} is missing from the store`)

  return deps.payment.createCheckoutSession({ accountId, email: account.email, plan: plan as BillingPlan })
}

/**
 * `POST /billing/portal-sessions`.
 *
 * The account holder changes plan or cancels renewal in the provider's hosted
 * portal. As with checkout, nothing is written locally: the provider remains the
 * source of truth and reports changes through the billing webhook.
 */
export async function createPortalSession(deps: CheckoutDeps, accountId: string): Promise<PortalSession> {
  const account = await deps.store.findAccountById(accountId)
  if (account === null) throw new Error(`Authenticated account ${accountId} is missing from the store`)

  return deps.payment.createPortalSession({ accountId, email: account.email })
}
