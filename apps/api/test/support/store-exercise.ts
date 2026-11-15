import { expect } from 'bun:test'
import {
  AccountNotFoundError,
  DuplicateApprovalLinkError,
  DuplicateEmailError,
  type ApiStore,
  type ApprovalLinkRecord,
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

  // Pairing codes: only the hash is stored, redemption is single use and the
  // expiry boundary belongs to the store, not to the service.
  await store.createPairingCode({
    id: `pair-1-${suffix}`,
    accountId: 'acc-2',
    codeHash: `hash-1-${suffix}`,
    createdAt: STORE_NOW,
    expiresAt: STORE_NOW + 600_000,
    usedAt: null,
  })
  expect(await store.consumePairingCode('acc-1', `hash-1-${suffix}`, STORE_NOW)).toBe(false)
  expect(await store.consumePairingCode('acc-2', 'wrong-hash', STORE_NOW)).toBe(false)
  expect(await store.consumePairingCode('acc-2', `hash-1-${suffix}`, STORE_NOW)).toBe(true)
  expect(await store.consumePairingCode('acc-2', `hash-1-${suffix}`, STORE_NOW + 1)).toBe(false)

  await store.createPairingCode({
    id: `pair-2-${suffix}`,
    accountId: 'acc-2',
    codeHash: `hash-2-${suffix}`,
    createdAt: STORE_NOW,
    expiresAt: STORE_NOW + 600_000,
    usedAt: null,
  })
  await store.createPairingCode({
    id: `pair-3-${suffix}`,
    accountId: 'acc-2',
    codeHash: `hash-3-${suffix}`,
    createdAt: STORE_NOW + 1,
    expiresAt: STORE_NOW + 600_001,
    usedAt: null,
  })
  await store.invalidatePairingCodes('acc-2', STORE_NOW + 2)
  expect(await store.consumePairingCode('acc-2', `hash-2-${suffix}`, STORE_NOW + 3)).toBe(false)
  expect(await store.consumePairingCode('acc-2', `hash-3-${suffix}`, STORE_NOW + 3)).toBe(false)

  // Expiry is exclusive: a code expiring at `now` is already gone.
  await store.createPairingCode({
    id: `pair-4-${suffix}`,
    accountId: 'acc-2',
    codeHash: `hash-4-${suffix}`,
    createdAt: STORE_NOW,
    expiresAt: STORE_NOW + 10,
    usedAt: null,
  })
  expect(await store.consumePairingCode('acc-2', `hash-4-${suffix}`, STORE_NOW + 10)).toBe(false)
  expect(await store.consumePairingCode('acc-2', `hash-4-${suffix}`, STORE_NOW + 9)).toBe(true)

  // Approval links: one row per (installId, requestId), a rotatable secret hash,
  // and exactly one decision per link.
  const link: ApprovalLinkRecord = {
    id: `link-1-${suffix}`,
    accountId: 'acc-1',
    installId: `install-${suffix}`,
    requestId: 'req-1',
    deviceId: `device-${suffix}`,
    tokenHash: `token-hash-1-${suffix}`,
    capability: 'capability-opaque',
    argsHash: 'args-hash-1',
    title: 'Title',
    body: 'Body',
    tool: 'email.send',
    keyArgs: { recipient: 'customer@example.test' },
    riskSummary: 'Leaves the machine',
    recipient: 'approver@example.test',
    status: 'pending',
    createdAt: STORE_NOW,
    expiresAt: STORE_NOW + 60_000,
    decidedAt: null,
    decidedBy: null,
  }
  await store.createApprovalLink(link)
  await expect(store.createApprovalLink({ ...link, id: `link-duplicate-${suffix}` })).rejects.toThrow(
    DuplicateApprovalLinkError,
  )
  expect(await store.findApprovalLinkById(link.id)).toMatchObject({
    tokenHash: link.tokenHash,
    argsHash: 'args-hash-1',
    keyArgs: { recipient: 'customer@example.test' },
  })
  expect((await store.findApprovalLinkByInstallRequest(link.installId, 'req-1'))?.id).toBe(link.id)
  expect(await store.findApprovalLinkByInstallRequest(link.installId, 'missing')).toBeNull()

  const refreshed = await store.refreshApprovalLink({
    id: link.id,
    tokenHash: `token-hash-2-${suffix}`,
    argsHash: 'args-hash-2',
    title: 'Title v2',
    body: 'Body v2',
    tool: null,
    keyArgs: null,
    riskSummary: null,
    recipient: null,
    expiresAt: STORE_NOW + 120_000,
  })
  expect(refreshed?.tokenHash).toBe(`token-hash-2-${suffix}`)
  expect(await store.findApprovalLinkById(link.id)).toMatchObject({ title: 'Title v2', tool: null, keyArgs: null })

  const decision = {
    id: `decision-1-${suffix}`,
    linkId: link.id,
    accountId: 'acc-1',
    installId: link.installId,
    requestId: 'req-1',
    envelope: { action: 'approve', nonce: 'nonce-1' },
    nonce: 'nonce-1',
    createdAt: STORE_NOW + 1,
    deliveredAt: null,
  }
  expect(await store.recordApprovalDecision(decision)).toBe(true)
  // The unique link id wins over the unique decision id.
  expect(await store.recordApprovalDecision({ ...decision, id: `decision-2-${suffix}` })).toBe(false)
  expect(await store.markApprovalLinkDecided(link.id, 'approved', STORE_NOW + 2, 'acc-1')).toBe(true)
  expect(await store.markApprovalLinkDecided(link.id, 'rejected', STORE_NOW + 3, 'acc-1')).toBe(false)
  expect(
    await store.refreshApprovalLink({
      id: link.id,
      tokenHash: `token-hash-3-${suffix}`,
      argsHash: 'args-hash-3',
      title: 'Too late',
      body: 'Too late',
      tool: null,
      keyArgs: null,
      riskSummary: null,
      recipient: null,
      expiresAt: STORE_NOW + 180_000,
    }),
  ).toBeNull()

  expect(await store.claimApprovalDecisions('other-install', 'acc-1', STORE_NOW + 4)).toHaveLength(0)
  expect(await store.claimApprovalDecisions(link.installId, 'acc-2', STORE_NOW + 4)).toHaveLength(0)
  const claimed = await store.claimApprovalDecisions(link.installId, 'acc-1', STORE_NOW + 5)
  expect(claimed).toHaveLength(1)
  expect(claimed[0]?.envelope).toEqual({ action: 'approve', nonce: 'nonce-1' })
  expect(await store.claimApprovalDecisions(link.installId, 'acc-1', STORE_NOW + 6)).toHaveLength(0)

  expect(await store.getApprovalEmailSettings('acc-1')).toBeNull()
  await store.saveApprovalEmailSettings({
    accountId: 'acc-1',
    address: 'approvals@example.test',
    channel: 'email',
    updatedAt: STORE_NOW,
  })
  await store.saveApprovalEmailSettings({
    accountId: 'acc-1',
    address: 'next@example.test',
    channel: 'email',
    updatedAt: STORE_NOW + 1,
  })
  expect(await store.getApprovalEmailSettings('acc-1')).toMatchObject({
    address: 'next@example.test',
    updatedAt: STORE_NOW + 1,
  })

  const auditId = `audit-1-${suffix}`
  await store.appendApprovalAudit({
    id: auditId,
    linkId: link.id,
    accountId: 'acc-1',
    event: 'link.created',
    at: STORE_NOW,
    detail: { outcome: 'pending' },
  })
  // Append-only and idempotent on the row id: a retry must not throw.
  await store.appendApprovalAudit({
    id: auditId,
    linkId: link.id,
    accountId: 'acc-1',
    event: 'link.created',
    at: STORE_NOW,
    detail: { outcome: 'pending' },
  })
}
