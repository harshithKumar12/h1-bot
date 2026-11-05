import { describe, expect, test } from 'bun:test'
import type { CheckoutSession, Entitlement, PortalSession } from '@h1bot/contracts'
import { FakePaymentProvider } from '../src/adapters/payment/fake-provider.js'
import type {
  CheckoutSessionInput,
  PaymentProviderPort,
  PortalSessionInput,
} from '../src/ports/payment-provider.js'
import { bodyOf, call, createHarness, errorCode, signup, TEST_START, TEST_WEBHOOK_SECRET } from './support/harness.js'

const CHECKOUT_TTL_MS = 30 * 60 * 1000

describe('POST /billing/checkout-sessions', () => {
  test('returns a hosted checkout URL from the payment provider', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'checkout@example.com')

    const result = await call(harness, 'POST', '/billing/checkout-sessions', {
      token: session.accessToken,
      body: { plan: 'monthly' },
    })

    expect(result.status).toBe(201)
    const checkout = bodyOf<CheckoutSession>(result)
    expect(checkout.url.startsWith('https://billing.h1bot.local/checkout/monthly?session=')).toBe(true)
    expect(checkout.expiresAt).toBe(TEST_START + CHECKOUT_TTL_MS)
    expect(Object.keys(checkout).toSorted()).toEqual(['expiresAt', 'url'])
  })

  test('sells the yearly plan too', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const result = await call(harness, 'POST', '/billing/checkout-sessions', {
      token: session.accessToken,
      body: { plan: 'yearly' },
    })
    expect(result.status).toBe(201)
    expect(bodyOf<CheckoutSession>(result).url).toContain('/checkout/yearly')
  })

  test('goes through the adapter with the account, its email and the plan', async () => {
    const fake = new FakePaymentProvider({ secret: TEST_WEBHOOK_SECRET, now: () => TEST_START, newId: () => 'session-1' })
    const seen: CheckoutSessionInput[] = []
    const spy: PaymentProviderPort = {
      name: fake.name,
      verifySignature: (input) => fake.verifySignature(input),
      parseEvent: (rawBody) => fake.parseEvent(rawBody),
      async createCheckoutSession(input) {
        seen.push(input)
        return fake.createCheckoutSession(input)
      },
      createPortalSession: (input) => fake.createPortalSession(input),
    }
    const harness = createHarness({ payment: spy })
    const session = await signup(harness, 'Buyer@Example.com')

    const result = await call(harness, 'POST', '/billing/checkout-sessions', {
      token: session.accessToken,
      body: { plan: 'yearly' },
    })

    expect(result.status).toBe(201)
    expect(bodyOf<CheckoutSession>(result).url).toBe('https://billing.h1bot.local/checkout/yearly?session=session-1')
    expect(seen).toEqual([{ accountId: session.accountId, email: 'buyer@example.com', plan: 'yearly' }])
  })

  test('does not open a subscription by itself', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const before = bodyOf<Entitlement>(await call(harness, 'GET', '/entitlement', { token: session.accessToken }))
    await call(harness, 'POST', '/billing/checkout-sessions', { token: session.accessToken, body: { plan: 'monthly' } })
    const after = bodyOf<Entitlement>(await call(harness, 'GET', '/entitlement', { token: session.accessToken }))

    expect(after).toEqual(before)
    expect(after.plan).toBe('trial')
    expect(await harness.store.findSubscription(session.accountId)).toBeNull()
  })

  test('rejects plans that are not sold and malformed bodies', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const post = (body: unknown): Promise<Awaited<ReturnType<typeof call>>> =>
      call(harness, 'POST', '/billing/checkout-sessions', { token: session.accessToken, body })

    for (const plan of ['free', 'trial', 'platinum', '', 42, undefined]) {
      const result = await post({ plan })
      expect(result.status).toBe(400)
      expect(errorCode(result)).toBe('invalid_plan')
    }

    const noBody = await call(harness, 'POST', '/billing/checkout-sessions', { token: session.accessToken })
    expect(noBody.status).toBe(400)
    expect(errorCode(noBody)).toBe('invalid_json')

    const notObject = await call(harness, 'POST', '/billing/checkout-sessions', {
      token: session.accessToken,
      rawBody: '[]',
      headers: { 'content-type': 'application/json' },
    })
    expect(notObject.status).toBe(400)
    expect(errorCode(notObject)).toBe('invalid_body')
  })

  test('requires a bearer token', async () => {
    const harness = createHarness()
    const result = await call(harness, 'POST', '/billing/checkout-sessions', { body: { plan: 'monthly' } })
    expect(result.status).toBe(401)
  })

  test('reports a provider failure as a 500 without leaking details', async () => {
    const failing: PaymentProviderPort = {
      name: 'fake',
      verifySignature: () => false,
      parseEvent: () => {
        throw new Error('not used by checkout')
      },
      createCheckoutSession: async () => {
        throw new Error('provider down: key sk_live_should_never_leak')
      },
      createPortalSession: async () => {
        throw new Error('provider down: key sk_live_should_never_leak')
      },
    }
    const harness = createHarness({ payment: failing })
    const session = await signup(harness)

    const result = await call(harness, 'POST', '/billing/checkout-sessions', {
      token: session.accessToken,
      body: { plan: 'monthly' },
    })
    expect(result.status).toBe(500)
    expect(errorCode(result)).toBe('internal_error')
    expect(JSON.stringify(result.body)).not.toContain('sk_live')
    expect(harness.errors).toHaveLength(1)
  })
})

describe('POST /billing/portal-sessions', () => {
  test('returns the hosted portal URL from the payment provider', async () => {
    const harness = createHarness()
    const session = await signup(harness, 'portal@example.com')

    const result = await call(harness, 'POST', '/billing/portal-sessions', { token: session.accessToken })

    expect(result.status).toBe(201)
    const portal = bodyOf<PortalSession>(result)
    expect(portal.url.startsWith('https://billing.h1bot.local/portal/')).toBe(true)
    expect(portal.url).toContain('?session=')
    expect(portal.expiresAt).toBe(TEST_START + CHECKOUT_TTL_MS)
    expect(Object.keys(portal).toSorted()).toEqual(['expiresAt', 'url'])
  })

  test('goes through the adapter with the account and its email', async () => {
    const fake = new FakePaymentProvider({ secret: TEST_WEBHOOK_SECRET, now: () => TEST_START, newId: () => 'portal-1' })
    const seen: PortalSessionInput[] = []
    const spy: PaymentProviderPort = {
      name: fake.name,
      verifySignature: (input) => fake.verifySignature(input),
      parseEvent: (rawBody) => fake.parseEvent(rawBody),
      createCheckoutSession: (input) => fake.createCheckoutSession(input),
      async createPortalSession(input) {
        seen.push(input)
        return fake.createPortalSession(input)
      },
    }
    const harness = createHarness({ payment: spy })
    const session = await signup(harness, 'Portal@Example.com')

    const result = await call(harness, 'POST', '/billing/portal-sessions', { token: session.accessToken })

    expect(result.status).toBe(201)
    expect(bodyOf<PortalSession>(result).url).toBe(
      `https://billing.h1bot.local/portal/${session.accountId}?session=portal-1`,
    )
    expect(seen).toEqual([{ accountId: session.accountId, email: 'portal@example.com' }])
  })

  test('does not change the local entitlement', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const before = bodyOf<Entitlement>(await call(harness, 'GET', '/entitlement', { token: session.accessToken }))
    await call(harness, 'POST', '/billing/portal-sessions', { token: session.accessToken })
    const after = bodyOf<Entitlement>(await call(harness, 'GET', '/entitlement', { token: session.accessToken }))

    expect(after).toEqual(before)
  })

  test('requires a bearer token', async () => {
    const harness = createHarness()
    const result = await call(harness, 'POST', '/billing/portal-sessions')
    expect(result.status).toBe(401)
  })

  test('reports a provider failure as a 500 without leaking details', async () => {
    const failing: PaymentProviderPort = {
      name: 'fake',
      verifySignature: () => false,
      parseEvent: () => {
        throw new Error('not used by the portal')
      },
      createCheckoutSession: () => {
        throw new Error('not used by the portal')
      },
      createPortalSession: async () => {
        throw new Error('provider down: key sk_live_should_never_leak')
      },
    }
    const harness = createHarness({ payment: failing })
    const session = await signup(harness)

    const result = await call(harness, 'POST', '/billing/portal-sessions', { token: session.accessToken })
    expect(result.status).toBe(500)
    expect(errorCode(result)).toBe('internal_error')
    expect(JSON.stringify(result.body)).not.toContain('sk_live')
    expect(harness.errors).toHaveLength(1)
  })
})
