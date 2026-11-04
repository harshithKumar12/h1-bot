import { expect } from 'bun:test'
import {
  AccountNotFoundError,
  DuplicateEmailError,
  type ApiStore,
  type EntitlementRecord,
  type SubscriptionRecord,
} from '../../src/ports/store.js'

/**
 * Shared behavioural checks for every store adapter, so the memory double and
 * the Postgres implementation cannot drift apart.
 */
export const STORE_NOW = 1_760_000_000_000

export async function exerciseStore(store: ApiStore, suffix: string): Promise<void> {
  const email = `store-${suffix}@example.com`

  await store.createAccount({
    id: 'acc-1',
    email,
    name: 'Ada',
    passwordHash: 'scrypt$fake',
    createdAt: STORE_NOW,
    updatedAt: STORE_NOW,
  })
  expect((await store.findAccountByEmail(email))?.id).toBe('acc-1')
  expect((await store.findAccountById('acc-1'))?.email).toBe(email)
  expect((await store.findAccountById('acc-1'))?.name).toBe('Ada')
  expect(await store.findAccountById('missing')).toBeNull()
  await expect(
    store.createAccount({
      id: 'acc-dup',
      email,
      name: '',
      passwordHash: 'scrypt$fake',
      createdAt: STORE_NOW,
      updatedAt: STORE_NOW,
    }),
  ).rejects.toBeInstanceOf(DuplicateEmailError)

  await store.createAccount({
    id: 'acc-2',
    email: `other-${email}`,
    name: '',
    passwordHash: 'scrypt$fake',
    createdAt: STORE_NOW,
    updatedAt: STORE_NOW,
  })

  const renamed = await store.updateAccountProfile('acc-1', { name: 'Grace' }, STORE_NOW + 5)
  expect(renamed).toMatchObject({ id: 'acc-1', email, name: 'Grace', updatedAt: STORE_NOW + 5 })

  const movedEmail = `moved-${suffix}@example.com`
  const moved = await store.updateAccountProfile('acc-1', { email: movedEmail }, STORE_NOW + 6)
  expect(moved).toMatchObject({ id: 'acc-1', email: movedEmail, name: 'Grace' })
  expect((await store.findAccountByEmail(movedEmail))?.id).toBe('acc-1')
  expect(await store.findAccountByEmail(email)).toBeNull()

  await expect(
    store.updateAccountProfile('acc-1', { email: `other-${email}` }, STORE_NOW + 7),
  ).rejects.toBeInstanceOf(DuplicateEmailError)
  await expect(
    store.updateAccountProfile('missing', { name: 'Nobody' }, STORE_NOW + 8),
  ).rejects.toBeInstanceOf(AccountNotFoundError)

  await store.createSession({
    id: 'sess-1',
    accountId: 'acc-1',
    refreshTokenHash: `hash-${suffix}`,
    createdAt: STORE_NOW,
    expiresAt: STORE_NOW + 1000,
    revokedAt: null,
  })
  expect((await store.findSessionById('sess-1'))?.accountId).toBe('acc-1')
  await store.revokeSession('sess-1', STORE_NOW + 10)
  expect((await store.findSessionById('sess-1'))?.revokedAt).toBe(STORE_NOW + 10)

  const device = {
    id: 'dev-1',
    accountId: 'acc-1',
    name: 'Studio',
    platform: 'windows' as const,
    createdAt: STORE_NOW,
    lastSeenAt: STORE_NOW,
    revokedAt: null,
  }
  await store.createDevice(device)
  await store.createDevice({ ...device, id: 'dev-2', name: 'Laptop', platform: 'macos', createdAt: STORE_NOW + 1 })
  await store.createDevice({ ...device, id: 'dev-other', accountId: 'acc-2', name: 'Elsewhere' })

  expect((await store.listDevices('acc-1')).map((row) => row.id).toSorted()).toEqual(['dev-1', 'dev-2'])
  expect((await store.findDevice('acc-1', 'dev-1'))?.name).toBe('Studio')
  expect(await store.findDevice('acc-2', 'dev-1')).toBeNull()
  expect((await store.findActiveDeviceByName('acc-1', 'studio'))?.id).toBe('dev-1')
  expect(await store.findActiveDeviceByName('acc-2', 'Studio')).toBeNull()
  expect(await store.countActiveDevices('acc-1')).toBe(2)

  expect(await store.revokeDevice('acc-2', 'dev-1', STORE_NOW + 20)).toBe(false)
  expect(await store.revokeDevice('acc-1', 'dev-1', STORE_NOW + 20)).toBe(true)
  expect(await store.revokeDevice('acc-1', 'dev-1', STORE_NOW + 30)).toBe(false)
  expect(await store.countActiveDevices('acc-1')).toBe(1)
  expect((await store.findDevice('acc-1', 'dev-1'))?.revokedAt).toBe(STORE_NOW + 20)

  const entitlement: EntitlementRecord = {
    accountId: 'acc-1',
    plan: 'trial',
    status: 'trial',
    botsUsed: 0,
    trialEndsAt: STORE_NOW + 1000,
    periodEndsAt: null,
    updatedAt: STORE_NOW,
  }
  await store.saveEntitlement(entitlement)
  expect(await store.getEntitlement('acc-1')).toEqual(entitlement)
  await store.saveEntitlement({
    ...entitlement,
    status: 'active',
    plan: 'monthly',
    periodEndsAt: STORE_NOW + 2000,
    updatedAt: STORE_NOW + 5,
  })
  expect(await store.getEntitlement('acc-1')).toMatchObject({
    status: 'active',
    plan: 'monthly',
    periodEndsAt: STORE_NOW + 2000,
  })

  const subscription: SubscriptionRecord = {
    id: 'sub-row-1',
    accountId: 'acc-1',
    plan: 'monthly',
    status: 'active',
    provider: 'fake',
    providerSubscriptionId: `provider-${suffix}`,
    currentPeriodEnd: STORE_NOW + 3000,
    createdAt: STORE_NOW,
    updatedAt: STORE_NOW,
  }
  await store.upsertSubscription(subscription)
  expect((await store.findSubscription('acc-1'))?.id).toBe('sub-row-1')
  expect((await store.findSubscriptionByProviderId('fake', subscription.providerSubscriptionId))?.accountId).toBe('acc-1')
  expect(await store.findSubscriptionByProviderId('stripe', subscription.providerSubscriptionId)).toBeNull()

  await store.upsertSubscription({
    ...subscription,
    status: 'cancelled',
    currentPeriodEnd: STORE_NOW + 4000,
    updatedAt: STORE_NOW + 10,
  })
  expect(await store.findSubscription('acc-1')).toMatchObject({
    status: 'cancelled',
    currentPeriodEnd: STORE_NOW + 4000,
  })

  const event = { provider: 'fake', eventId: `evt-${suffix}`, type: 'subscription.activated', at: STORE_NOW }
  expect(await store.claimWebhookEvent(event)).toBe(true)
  expect(await store.claimWebhookEvent(event)).toBe(false)
  expect(await store.claimWebhookEvent({ ...event, provider: 'other' })).toBe(true)
}
