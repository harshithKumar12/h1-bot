import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { RazorpayPaymentProvider } from '../src/adapters/payment/razorpay-provider.js'
import { createPaymentProvider } from '../src/adapters/payment/index.js'
import { loadConfig } from '../src/config.js'
import type { SignatureInput } from '../src/ports/payment-provider.js'

const KEY_ID = 'rzp_test_key'
const KEY_SECRET = 'rzp_test_secret'
const WEBHOOK_SECRET = 'rzp_webhook_secret'
const MONTHLY = 'plan_monthly_1'
const YEARLY = 'plan_yearly_1'

function provider(options: { portalUrl?: string | null } = {}): RazorpayPaymentProvider {
  return new RazorpayPaymentProvider({
    keyId: KEY_ID,
    keySecret: KEY_SECRET,
    webhookSecret: WEBHOOK_SECRET,
    monthlyPlanId: MONTHLY,
    yearlyPlanId: YEARLY,
    portalUrl: options.portalUrl ?? null,
    now: () => 1_700_000_000_000,
  })
}

function signature(rawBody: string, secret = WEBHOOK_SECRET): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex')
}

function subscriptionEntity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sub_abc',
    plan_id: MONTHLY,
    status: 'active',
    current_end: 1_700_000_300,
    notes: { accountId: 'acct_1', plan: 'monthly', email: 'a@example.com' },
    ...overrides,
  }
}

function subscriptionEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entity: 'event',
    event: 'subscription.activated',
    contains: ['subscription'],
    payload: { subscription: { entity: subscriptionEntity() } },
    created_at: 1_700_000_000,
    ...overrides,
  }
}

function signed(input: SignatureInput): SignatureInput {
  return {
    ...input,
    headers: { 'x-razorpay-signature': signature(input.rawBody) },
  }
}

describe('RazorpayPaymentProvider', () => {
  test('verifies a razorpay signature from its own header', () => {
    const p = provider()
    const rawBody = JSON.stringify(subscriptionEvent())
    expect(p.verifySignature(signed({ rawBody, signature: null, headers: {} }))).toBe(true)
    expect(
      p.verifySignature({
        rawBody,
        signature: null,
        headers: { 'x-razorpay-signature': signature(rawBody, 'wrong') },
      }),
    ).toBe(false)
    expect(p.verifySignature({ rawBody, signature: null, headers: {} })).toBe(false)
    // The generic X-Signature header is ignored: Razorpay does not send it.
    expect(p.verifySignature({ rawBody, signature: 'deadbeef', headers: {} })).toBe(false)
  })

  test('maps an activated subscription, using the header event id', () => {
    const p = provider()
    const rawBody = JSON.stringify(subscriptionEvent())
    const event = p.parseEvent(rawBody, {
      'x-razorpay-event-id': 'evt_rzp_1',
      'x-razorpay-signature': signature(rawBody),
    })
    expect(event).toMatchObject({
      id: 'evt_rzp_1',
      provider: 'razorpay',
      type: 'subscription.activated',
      accountId: 'acct_1',
      plan: 'monthly',
      providerSubscriptionId: 'sub_abc',
      periodEndsAt: 1_700_000_300_000,
    })
  })

  test('maps charged to renewed and lifecycle events', () => {
    const p = provider()
    const charged = p.parseEvent(
      JSON.stringify(
        subscriptionEvent({
          event: 'subscription.charged',
          payload: { subscription: { entity: subscriptionEntity() } },
        }),
      ),
      { 'x-razorpay-event-id': 'evt_r1' },
    )
    expect(charged.type).toBe('subscription.renewed')

    const cancelled = p.parseEvent(
      JSON.stringify(
        subscriptionEvent({
          event: 'subscription.cancelled',
          payload: { subscription: { entity: subscriptionEntity({ id: 'sub_abc' }) } },
        }),
      ),
      { 'x-razorpay-event-id': 'evt_c1' },
    )
    expect(cancelled).toMatchObject({ type: 'subscription.cancelled', accountId: 'acct_1' })

    const failed = p.parseEvent(
      JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { notes: { accountId: 'acct_1' } } } },
      }),
      { 'x-razorpay-event-id': 'evt_f1' },
    )
    expect(failed).toMatchObject({ type: 'payment.failed', accountId: 'acct_1', providerSubscriptionId: null })
  })

  test('maps the plan from the configured plan id and rejects unknown plans', () => {
    const p = provider()
    const event = p.parseEvent(
      JSON.stringify(
        subscriptionEvent({
          payload: { subscription: { entity: subscriptionEntity({ plan_id: YEARLY, notes: { accountId: 'acct_1', plan: 'yearly' } }) } },
        }),
      ),
      { 'x-razorpay-event-id': 'evt_y' },
    )
    // `plan` exists only on the started/renewed variant; the fixture is `activated`.
    if (event.type !== 'subscription.activated') throw new Error('expected a started event')
    expect(event.plan).toBe('yearly')

    expect(() =>
      p.parseEvent(
        JSON.stringify(
          subscriptionEvent({
            payload: { subscription: { entity: subscriptionEntity({ plan_id: 'plan_other', notes: { accountId: 'acct_1' } }) } },
          }),
        ),
        { 'x-razorpay-event-id': 'evt_o' },
      ),
    ).toThrow(/not configured/)
  })

  test('creates a subscription and returns the hosted checkout url', async () => {
    const requests: { url: string; init: RequestInit }[] = []
    const p = new RazorpayPaymentProvider({
      keyId: KEY_ID,
      keySecret: KEY_SECRET,
      webhookSecret: WEBHOOK_SECRET,
      monthlyPlanId: MONTHLY,
      yearlyPlanId: YEARLY,
      portalUrl: null,
      now: () => 1_700_000_000_000,
      apiBaseUrl: 'https://razorpay.test',
      fetchImpl: (async (url: string | URL | Request, init: RequestInit | undefined) => {
        requests.push({ url: String(url), init: init ?? {} })
        return new Response(JSON.stringify({ id: 'sub_new', short_url: 'https://pay.razorpay.test/MONTHLY' }), {
          status: 200,
        })
      }) as unknown as typeof fetch,
    })
    const session = await p.createCheckoutSession({ accountId: 'acct_1', email: 'a@example.com', plan: 'monthly' })
    expect(session).toEqual({ url: 'https://pay.razorpay.test/MONTHLY', expiresAt: 1_700_001_800_000 })

    expect(requests[0]?.url).toBe('https://razorpay.test/v1/subscriptions')
    const headers = requests[0]?.init.headers as Record<string, string>
    expect(headers?.authorization).toBe(`Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}`)
    const body = JSON.parse(String(requests[0]?.init.body)) as Record<string, unknown>
    expect(body.plan_id).toBe(MONTHLY)
    expect(body.total_count).toBe(120)
    expect(body.notes).toEqual({ accountId: 'acct_1', plan: 'monthly', email: 'a@example.com' })
  })

  test('portal honours the configured url and fails honestly without one', async () => {
    const configured = provider({ portalUrl: 'https://billing.h1bot.app/razorpay' })
    await expect(configured.createPortalSession({ accountId: 'acct_1', email: 'a@example.com' })).resolves.toEqual({
      url: 'https://billing.h1bot.app/razorpay',
      expiresAt: 1_700_001_800_000,
    })

    const none = provider()
    await expect(none.createPortalSession({ accountId: 'acct_1', email: 'a@example.com' })).rejects.toThrow(/portal/)
  })
})

describe('Razorpay wiring', () => {
  test('loadConfig reads razorpay settings from the environment only when selected', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      H1BOT_PAYMENT_PROVIDER: 'razorpay',
      H1BOT_WEBHOOK_SECRET: WEBHOOK_SECRET,
      H1BOT_RAZORPAY_KEY_ID: KEY_ID,
      H1BOT_RAZORPAY_KEY_SECRET: KEY_SECRET,
      H1BOT_RAZORPAY_MONTHLY_PLAN_ID: MONTHLY,
      H1BOT_RAZORPAY_YEARLY_PLAN_ID: YEARLY,
      H1BOT_RAZORPAY_PORTAL_URL: 'https://billing.h1bot.app/rzp',
    })
    expect(config.payment.provider).toBe('razorpay')
    expect(config.payment.razorpay).toMatchObject({
      keyId: KEY_ID,
      monthlyPlanId: MONTHLY,
      portalUrl: 'https://billing.h1bot.app/rzp',
    })

    const fake = loadConfig({ NODE_ENV: 'test' })
    expect(fake.payment.razorpay).toBeNull()
  })

  test('createPaymentProvider builds a razorpay adapter from config', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      H1BOT_PAYMENT_PROVIDER: 'razorpay',
      H1BOT_WEBHOOK_SECRET: WEBHOOK_SECRET,
      H1BOT_RAZORPAY_KEY_ID: KEY_ID,
      H1BOT_RAZORPAY_KEY_SECRET: KEY_SECRET,
      H1BOT_RAZORPAY_MONTHLY_PLAN_ID: MONTHLY,
      H1BOT_RAZORPAY_YEARLY_PLAN_ID: YEARLY,
    })
    const adapter = createPaymentProvider(config.payment)
    expect(adapter.name).toBe('razorpay')
  })
})
