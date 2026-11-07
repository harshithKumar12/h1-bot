import { describe, expect, test } from 'bun:test'
import type { Entitlement } from '@h1bot/contracts'
import { canCreateBot, canStartTask } from '../src/domain/entitlement.js'
import { bodyOf, call, createHarness, errorCode, login, postWebhook, signWebhook, signup, webhookEvent } from './support/harness.js'

const DAY_MS = 24 * 60 * 60 * 1000

async function entitlementOf(harness: ReturnType<typeof createHarness>, token: string): Promise<Entitlement> {
  return bodyOf<Entitlement>(await call(harness, 'GET', '/entitlement', { token }))
}

describe('billing webhook', () => {
  test('activates the monthly plan with its limits', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const periodEndsAt = harness.clock.now() + 30 * DAY_MS

    const result = await postWebhook(
      harness,
      webhookEvent({ data: { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 'sub_m', periodEndsAt } }),
    )
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ received: true, duplicate: false })

    const entitlement = await entitlementOf(harness, session.accessToken)
    expect(entitlement.plan).toBe('monthly')
    expect(entitlement.status).toBe('active')
    expect(entitlement.botLimit).toBe(10)
    expect(entitlement.deviceLimit).toBe(3)
    expect(entitlement.periodEndsAt).toBe(periodEndsAt)
    expect(entitlement.features).toEqual({ automation: true, integrations: true })
    expect(canCreateBot(entitlement, harness.clock.now())).toBe(true)
    expect(canStartTask(entitlement, harness.clock.now())).toBe(true)
  })

  test('activates the yearly plan with its limits', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    await postWebhook(
      harness,
      webhookEvent({
        id: 'evt_yearly',
        data: {
          accountId: session.accountId,
          plan: 'yearly',
          providerSubscriptionId: 'sub_y',
          periodEndsAt: harness.clock.now() + 365 * DAY_MS,
        },
      }),
    )
    const entitlement = await entitlementOf(harness, session.accessToken)
    expect(entitlement.plan).toBe('yearly')
    expect(entitlement.botLimit).toBe(50)
    expect(entitlement.deviceLimit).toBe(5)
  })

  test('is idempotent for a repeated event id', async () => {
    const harness = createHarness()
    const email = 'idempotent@example.com'
    const password = 'a good password'
    const session = await signup(harness, email, password)
    const first = harness.clock.now() + 30 * DAY_MS
    const event = webhookEvent({
      id: 'evt_same',
      data: { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 'sub_1', periodEndsAt: first },
    })

    expect((await postWebhook(harness, event)).status).toBe(200)
    harness.clock.advance(DAY_MS)

    const repeated = await postWebhook(
      harness,
      webhookEvent({
        id: 'evt_same',
        data: { accountId: session.accountId, plan: 'yearly', providerSubscriptionId: 'sub_1', periodEndsAt: harness.clock.now() + 999 * DAY_MS },
      }),
    )
    expect(repeated.status).toBe(200)
    expect(repeated.body).toEqual({ received: true, duplicate: true })

    const later = await login(harness, email, password)
    const entitlement = await entitlementOf(harness, later.accessToken)
    expect(entitlement.plan).toBe('monthly')
    expect(entitlement.periodEndsAt).toBe(first)
  })

  test('renews the period for the same subscription', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const data = { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 'sub_r' }

    await postWebhook(harness, webhookEvent({ id: 'evt_a', data: { ...data, periodEndsAt: harness.clock.now() + 30 * DAY_MS } }))
    const renewedUntil = harness.clock.now() + 60 * DAY_MS
    await postWebhook(
      harness,
      webhookEvent({ id: 'evt_b', type: 'subscription.renewed', data: { ...data, periodEndsAt: renewedUntil } }),
    )

    expect((await entitlementOf(harness, session.accessToken)).periodEndsAt).toBe(renewedUntil)
    const subscription = await harness.store.findSubscription(session.accountId)
    expect(subscription?.providerSubscriptionId).toBe('sub_r')
    expect(subscription?.currentPeriodEnd).toBe(renewedUntil)
    expect(await harness.store.findSubscriptionByProviderId('fake', 'sub_r')).toMatchObject({ id: subscription?.id })
  })

  test('cancellation and expiry block new work but keep the record', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const data = { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 'sub_c' }
    await postWebhook(harness, webhookEvent({ id: 'evt_c1', data: { ...data, periodEndsAt: harness.clock.now() + 30 * DAY_MS } }))

    const cancelled = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_c2', type: 'subscription.cancelled', data }),
    )
    expect(cancelled.status).toBe(200)
    const afterCancel = await entitlementOf(harness, session.accessToken)
    expect(afterCancel.status).toBe('cancelled')
    expect(canStartTask(afterCancel, harness.clock.now())).toBe(false)
    expect(afterCancel.plan).toBe('monthly')

    await postWebhook(harness, webhookEvent({ id: 'evt_c3', type: 'subscription.expired', data }))
    const afterExpiry = await entitlementOf(harness, session.accessToken)
    expect(afterExpiry.status).toBe('expired')
    expect(canCreateBot(afterExpiry, harness.clock.now())).toBe(false)
  })

  test('a lapsed period reads as expired without a scheduled job', async () => {
    const harness = createHarness()
    const email = 'lapsed@example.com'
    const password = 'a good password'
    const session = await signup(harness, email, password)
    await postWebhook(
      harness,
      webhookEvent({
        id: 'evt_lapse',
        data: {
          accountId: session.accountId,
          plan: 'monthly',
          providerSubscriptionId: 'sub_l',
          periodEndsAt: harness.clock.now() + 30 * DAY_MS,
        },
      }),
    )
    harness.clock.advance(30 * DAY_MS + 1)
    const later = await login(harness, email, password)
    const entitlement = await entitlementOf(harness, later.accessToken)
    expect(entitlement.status).toBe('expired')
    expect(canStartTask(entitlement, harness.clock.now())).toBe(false)
    expect(entitlement.botLimit).toBe(10)
  })

  test('a lapsed trial falls back to Free with nothing owed', async () => {
    const harness = createHarness()
    const email = 'trial-ended@example.com'
    const password = 'a good password'
    const session = await signup(harness, email, password)

    // Until the trial ends the account is still on trial.
    const duringTrial = await entitlementOf(harness, session.accessToken)
    expect(duringTrial.plan).toBe('trial')
    expect(duringTrial.status).toBe('trial')

    harness.clock.advance(10 * DAY_MS + 1)
    const later = await login(harness, email, password)
    const entitlement = await entitlementOf(harness, later.accessToken)
    expect(entitlement.plan).toBe('free')
    expect(entitlement.status).toBe('active')
    expect(entitlement.botLimit).toBe(2)
    expect(entitlement.deviceLimit).toBe(2)
    expect(entitlement.trialEndsAt).toBeNull()
    expect(entitlement.periodEndsAt).toBeNull()
    expect(entitlement.features).toEqual({ automation: false, integrations: false })
    // Free keeps working: new tasks are allowed and two bots may be created.
    expect(canStartTask(entitlement, harness.clock.now())).toBe(true)
    expect(canCreateBot(entitlement, harness.clock.now())).toBe(true)

    // The local server still reports bots beyond the limit, so the desktop can
    // mark the extras read-only instead of deleting them.
    const record = await harness.store.getEntitlement(session.accountId)
    expect(record).not.toBeNull()
    if (record === null) throw new Error('missing entitlement record')
    await harness.store.saveEntitlement({ ...record, botsUsed: 3 })
    const overLimit = await entitlementOf(harness, later.accessToken)
    expect(overLimit.botsUsed).toBe(3)
    expect(overLimit.botLimit).toBe(2)
    expect(canCreateBot(overLimit, harness.clock.now())).toBe(false)
    expect(canStartTask(overLimit, harness.clock.now())).toBe(true)
  })

  test('payment.failed is recorded without revoking access', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const data = { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 'sub_f' }
    await postWebhook(harness, webhookEvent({ id: 'evt_f1', data: { ...data, periodEndsAt: harness.clock.now() + 30 * DAY_MS } }))

    const failed = await postWebhook(harness, webhookEvent({ id: 'evt_f2', type: 'payment.failed', data }))
    expect(failed.status).toBe(200)
    const entitlement = await entitlementOf(harness, session.accessToken)
    expect(entitlement.status).toBe('active')
    expect(canStartTask(entitlement, harness.clock.now())).toBe(true)
  })

  test('ignores lifecycle events that arrive before activation', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const result = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_early', type: 'subscription.expired', data: { accountId: session.accountId, providerSubscriptionId: 'sub_missing' } }),
    )
    expect(result.status).toBe(200)
    expect((await entitlementOf(harness, session.accessToken)).status).toBe('trial')
  })

  test('rejects a bad or missing signature before parsing', async () => {
    const harness = createHarness()
    const event = webhookEvent()

    const wrongSecret = await postWebhook(harness, event, { secret: 'not-the-secret' })
    expect(wrongSecret.status).toBe(400)
    expect(errorCode(wrongSecret)).toBe('invalid_signature')

    const missing = await postWebhook(harness, event, { signature: null })
    expect(missing.status).toBe(400)
    expect(errorCode(missing)).toBe('invalid_signature')

    const rawBody = JSON.stringify(event)
    const tampered = await postWebhook(harness, event, {
      rawBody: `${rawBody} `,
      signature: signWebhook(rawBody),
    })
    expect(tampered.status).toBe(400)
    expect(errorCode(tampered)).toBe('invalid_signature')
  })

  test('rejects a subscription id already bound to another account', async () => {
    const harness = createHarness()
    const first = await signup(harness)
    const second = await signup(harness)
    const shared = { plan: 'monthly', providerSubscriptionId: 'sub_shared', periodEndsAt: harness.clock.now() + DAY_MS }

    expect((await postWebhook(harness, webhookEvent({ id: 'evt_own', data: { ...shared, accountId: first.accountId } }))).status).toBe(200)
    const hijack = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_hijack', data: { ...shared, accountId: second.accountId } }),
    )
    expect(hijack.status).toBe(400)
    expect(errorCode(hijack)).toBe('subscription_account_mismatch')
  })

  test('rejects malformed events, provider mismatch and unknown accounts', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const malformed = await postWebhook(harness, { id: 'evt_x' })
    expect(malformed.status).toBe(400)
    expect(errorCode(malformed)).toBe('invalid_event')

    const unknownType = await postWebhook(harness, webhookEvent({ id: 'evt_t', type: 'invoice.paid' }))
    expect(unknownType.status).toBe(400)
    expect(errorCode(unknownType)).toBe('invalid_event')

    const wrongProvider = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_p', provider: 'stripe', data: { accountId: session.accountId, plan: 'monthly', providerSubscriptionId: 's', periodEndsAt: harness.clock.now() + DAY_MS } }),
    )
    expect(wrongProvider.status).toBe(400)
    expect(errorCode(wrongProvider)).toBe('provider_mismatch')

    const unknownAccount = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_u', data: { accountId: 'no-such-account', plan: 'monthly', providerSubscriptionId: 's', periodEndsAt: harness.clock.now() + DAY_MS } }),
    )
    expect(unknownAccount.status).toBe(400)
    expect(errorCode(unknownAccount)).toBe('unknown_account')

    const invalidPlan = await postWebhook(
      harness,
      webhookEvent({ id: 'evt_plan', data: { accountId: session.accountId, plan: 'platinum', providerSubscriptionId: 's', periodEndsAt: harness.clock.now() + DAY_MS } }),
    )
    expect(invalidPlan.status).toBe(400)
    expect(errorCode(invalidPlan)).toBe('invalid_event')
  })
})
