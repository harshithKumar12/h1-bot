import { describe, expect, test } from 'bun:test'
import type { ApprovalLinkSummary } from '@h1bot/contracts'
import type { PairedDeviceResponse } from '../src/services/device.js'
import type {
  ApprovalDecisionContext,
  ApprovalEmailSettingsView,
  ApprovalLinkCreated,
  RelayDecision,
} from '../src/services/approval-links.js'
import {
  canonicalDecisionPayload,
  hashLinkToken,
  verifyDecisionSignature,
  publicKeyForPrivateKey,
} from '../src/security/approval-link.js'
import {
  TEST_APPROVAL_LINKS,
  TEST_APPROVAL_PUBLIC_KEY,
  TEST_APPROVAL_SIGNING_KEY,
  bodyOf,
  call,
  createHarness,
  errorCode,
  login,
  mintPairingCode,
  pairDevice,
  signup,
  type Harness,
  type Session,
} from './support/harness.js'

/**
 * The relay's contract with the world:
 *
 * - an email carries a redacted summary and a single-use secret;
 * - opening the link decides nothing, however many times it is fetched;
 * - only the link's own account, with the link secret and a CSRF token, can
 *   queue a decision;
 * - the queued decision is signed, collected once, and still verified by the
 *   desktop before anything runs.
 */

interface Pairing {
  readonly session: Session
  readonly deviceToken: string
  readonly deviceId: string
  readonly installId: string
}

async function withDevice(harness: Harness, email?: string): Promise<Pairing> {
  const session = await signup(harness, email)
  const { code } = await mintPairingCode(harness, session.accessToken)
  const paired = await pairDevice(harness, session.accessToken, code)
  expect(paired.status).toBe(200)
  const device = bodyOf<PairedDeviceResponse>(paired)
  return { session, deviceToken: device.credential, deviceId: device.id, installId: 'install-1' }
}

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installId: 'install-1',
    requestId: 'req-1',
    title: 'Send an email to the customer',
    body: 'The agent wants to send one message to billing@customer.test.',
    tool: 'email.send',
    keyArgs: { recipient: 'billing@customer.test' },
    riskSummary: 'Leaves the machine',
    capability: 'cap-abc123',
    argsHash: 'args-hash-abc123',
    createdAt: 0,
    expiresAt: 0,
    ...overrides,
  }
}

async function createLink(
  harness: Harness,
  pairing: Pairing,
  overrides: Record<string, unknown> = {},
): Promise<ApprovalLinkCreated> {
  const result = await call(harness, 'POST', '/approval-links', {
    token: pairing.deviceToken,
    body: createBody({ installId: pairing.installId, ...overrides }),
  })
  expect(result.status).toBe(201)
  return bodyOf<ApprovalLinkCreated>(result)
}

async function context(harness: Harness, session: Session, linkId: string): Promise<ApprovalDecisionContext> {
  const result = await call(harness, 'GET', `/approval-links/${linkId}/decision-context`, {
    token: session.accessToken,
  })
  expect(result.status).toBe(200)
  return bodyOf<ApprovalDecisionContext>(result)
}

async function decide(
  harness: Harness,
  session: Session,
  linkId: string,
  token: string,
  csrf: string,
  action: 'approve' | 'reject' = 'approve',
) {
  return call(harness, 'POST', `/approval-links/${linkId}/decisions?token=${encodeURIComponent(token)}`, {
    token: session.accessToken,
    headers: { 'x-h1bot-csrf': csrf },
    body: { action },
  })
}

describe('approval link relay', () => {
  test('mails a redacted summary and stores only a token hash', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const link = await createLink(harness, pairing)

    expect(link.requestId).toBe('req-1')
    expect(link.installId).toBe(pairing.installId)
    expect(link.status).toBe('pending')
    expect(link.token.length).toBeGreaterThanOrEqual(20)
    expect(link.url).toBe(`https://h1bot.test/#/approval/${link.id}?token=${encodeURIComponent(link.token)}`)

    const record = await harness.store.findApprovalLinkById(link.id)
    expect(record).not.toBeNull()
    expect(record?.tokenHash).toBe(hashLinkToken(link.token))
    expect(record?.tokenHash).not.toContain(link.token)
    expect(record?.capability).toBe('cap-abc123')
    expect(record?.argsHash).toBe('args-hash-abc123')

    expect(harness.email.outbox).toHaveLength(1)
    const mail = harness.email.outbox[0]
    expect(mail?.to).toBe(record?.recipient ?? '')
    expect(mail?.subject).toContain('Send an email to the customer')
    expect(mail?.text).toContain(link.url)
    expect(mail?.text).toContain('must be online')
    // Neither the capability nor the argument hash may leave the machine.
    expect(mail?.text).not.toContain('cap-abc123')
    expect(mail?.text).not.toContain('args-hash-abc123')

    const summary = await call(harness, 'GET', `/approval-links/${link.id}?token=${encodeURIComponent(link.token)}`)
    expect(summary.status).toBe(200)
    const read = bodyOf<ApprovalLinkSummary & Record<string, unknown>>(summary)
    expect(read.title).toBe('Send an email to the customer')
    expect(read.keyArgs).toEqual({ recipient: 'billing@customer.test' })
    expect(read).not.toHaveProperty('capability')
    expect(read).not.toHaveProperty('argsHash')
    expect(read).not.toHaveProperty('token')
  })

  test('the desktop can pin a link expiry inside the server TTL', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)

    const requested = harness.clock.now() + 30 * 60_000
    const pinned = await createLink(harness, pairing, { requestId: 'req-pinned', expiresAt: requested })
    expect(pinned.expiresAt).toBe(requested)

    // A value beyond the TTL is ignored, never lengthened: the server default
    // applies so a caller cannot keep a link alive indefinitely.
    const tooFar = harness.clock.now() + 365 * 24 * 60 * 60_000
    const fallback = await createLink(harness, pairing, { requestId: 'req-far', expiresAt: tooFar })
    expect(fallback.expiresAt).toBeLessThan(tooFar)
    expect(fallback.expiresAt).toBeGreaterThan(harness.clock.now() + 60_000)
  })

  test('a wrong or missing token cannot read or decide', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const link = await createLink(harness, pairing)

    const wrong = await call(harness, 'GET', `/approval-links/${link.id}?token=not-the-token`)
    expect(wrong.status).toBe(404)
    expect(errorCode(wrong)).toBe('approval_link_not_found')

    const missing = await call(harness, 'GET', `/approval-links/${link.id}`)
    expect(missing.status).toBe(404)

    const unknown = await call(harness, 'GET', `/approval-links/does-not-exist?token=${link.token}`)
    expect(unknown.status).toBe(404)

    const decision = await decide(harness, pairing.session, link.id, 'not-the-token', 'csrf', 'approve')
    expect(decision.status).toBe(403) // CSRF is checked before the token, so this is a CSRF failure
    expect(errorCode(decision)).toBe('csrf_invalid')
  })

  test('opening the link never decides, however often it is prefetched', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const link = await createLink(harness, pairing)

    for (let i = 0; i < 3; i += 1) {
      const summary = await call(harness, 'GET', `/approval-links/${link.id}?token=${link.token}`)
      expect(summary.status).toBe(200)
      expect(bodyOf<ApprovalLinkSummary>(summary).status).toBe('pending')
    }

    const record = await harness.store.findApprovalLinkById(link.id)
    expect(record?.status).toBe('pending')
    expect(record?.decidedAt).toBeNull()

    const polled = await call(harness, 'GET', `/approval-decisions?installId=${pairing.installId}`, {
      token: pairing.deviceToken,
    })
    expect(bodyOf<{ decisions: RelayDecision[] }>(polled).decisions).toHaveLength(0)
  })

  test('re-posting the same request rotates the secret and re-sends', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const first = await createLink(harness, pairing)

    const again = await call(harness, 'POST', '/approval-links', {
      token: pairing.deviceToken,
      body: createBody({ installId: pairing.installId }),
    })
    expect(again.status).toBe(200)
    const second = bodyOf<ApprovalLinkCreated>(again)
    expect(second.id).toBe(first.id)
    expect(second.resent).toBe(true)
    expect(second.token).not.toBe(first.token)
    expect(harness.email.outbox).toHaveLength(2)

    const oldToken = await call(harness, 'GET', `/approval-links/${first.id}?token=${first.token}`)
    expect(oldToken.status).toBe(404)
    const newToken = await call(harness, 'GET', `/approval-links/${second.id}?token=${second.token}`)
    expect(newToken.status).toBe(200)
  })

  test('deciding needs a web session, a CSRF token, the link secret and the right account', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness, 'owner@example.com')
    const link = await createLink(harness, pairing)
    const ctx = await context(harness, pairing.session, link.id)
    expect(ctx.canDecide).toBe(true)
    expect(ctx.summary.id).toBe(link.id)

    const noSession = await call(harness, 'POST', `/approval-links/${link.id}/decisions?token=${link.token}`, {
      headers: { 'x-h1bot-csrf': ctx.csrfToken },
      body: { action: 'approve' },
    })
    expect(noSession.status).toBe(401)

    const deviceSession = await decide(
      { ...harness, api: harness.api },
      { ...pairing.session, accessToken: pairing.deviceToken },
      link.id,
      link.token,
      ctx.csrfToken,
    )
    expect(deviceSession.status).toBe(401)

    const noCsrf = await call(harness, 'POST', `/approval-links/${link.id}/decisions?token=${link.token}`, {
      token: pairing.session.accessToken,
      body: { action: 'approve' },
    })
    expect(noCsrf.status).toBe(403)
    expect(errorCode(noCsrf)).toBe('csrf_invalid')

    const stranger = await signup(harness, 'stranger@example.com')
    const strangerContext = await call(harness, 'GET', `/approval-links/${link.id}/decision-context`, {
      token: stranger.accessToken,
    })
    expect(strangerContext.status).toBe(403)
    expect(errorCode(strangerContext)).toBe('approval_link_wrong_account')

    const stolen = await decide(harness, stranger, link.id, link.token, ctx.csrfToken, 'approve')
    // The CSRF token is scoped to the owner, so a stranger's POST dies there
    // first; the account check below it is defence in depth for the same rule.
    expect(stolen.status).toBe(403)
    expect(errorCode(stolen)).toBe('csrf_invalid')

    expect((await harness.store.findApprovalLinkById(link.id))?.status).toBe('pending')
  })

  test('a queued decision is signed, collected once and replay-proof', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const link = await createLink(harness, pairing)
    const ctx = await context(harness, pairing.session, link.id)

    const decided = await decide(harness, pairing.session, link.id, link.token, ctx.csrfToken, 'approve')
    expect(decided.status).toBe(200)
    const decision = bodyOf<RelayDecision>(decided)
    expect(decision.outcome).toBe('approved')
    expect(decision.requestId).toBe('req-1')
    expect(decision.envelope.deviceId).toBe(`web:${pairing.session.accountId}`)
    expect(decision.envelope.action).toBe('approve')

    const payload = canonicalDecisionPayload({
      capability: decision.envelope.capability,
      argsHash: decision.envelope.argsHash,
      linkId: decision.linkId,
      requestId: decision.requestId,
      installId: decision.installId,
      deviceId: decision.envelope.deviceId,
      action: decision.envelope.action,
      decidedAt: decision.envelope.decidedAt,
      nonce: decision.envelope.nonce,
      expiresAt: decision.envelope.expiresAt,
    })
    expect(verifyDecisionSignature(TEST_APPROVAL_PUBLIC_KEY, payload, decision.envelope.signature)).toBe(true)
    expect(publicKeyForPrivateKey(TEST_APPROVAL_SIGNING_KEY)).toBe(TEST_APPROVAL_PUBLIC_KEY)

    // Tampering with any signed field breaks the signature.
    const tampered = canonicalDecisionPayload({
      capability: decision.envelope.capability,
      argsHash: 'args-hash-evil',
      linkId: decision.linkId,
      requestId: decision.requestId,
      installId: decision.installId,
      deviceId: decision.envelope.deviceId,
      action: decision.envelope.action,
      decidedAt: decision.envelope.decidedAt,
      nonce: decision.envelope.nonce,
      expiresAt: decision.envelope.expiresAt,
    })
    expect(verifyDecisionSignature(TEST_APPROVAL_PUBLIC_KEY, tampered, decision.envelope.signature)).toBe(false)

    // Replay: the link is spent and the second answer is refused.
    const replay = await decide(harness, pairing.session, link.id, link.token, ctx.csrfToken, 'reject')
    expect(replay.status).toBe(409)
    expect(errorCode(replay)).toBe('approval_link_already_decided')
    expect((await harness.store.findApprovalLinkById(link.id))?.status).toBe('approved')

    // The summary still shows the final state, and the secret is still required.
    const summary = await call(harness, 'GET', `/approval-links/${link.id}?token=${link.token}`)
    expect(bodyOf<ApprovalLinkSummary>(summary).status).toBe('approved')

    // Poll: claimed exactly once, oldest first.
    const firstPoll = await call(harness, 'GET', `/approval-decisions?installId=${pairing.installId}`, {
      token: pairing.deviceToken,
    })
    expect(firstPoll.status).toBe(200)
    const claimed = bodyOf<{ decisions: RelayDecision[] }>(firstPoll).decisions
    expect(claimed).toHaveLength(1)
    expect(claimed[0]?.linkId).toBe(link.id)
    expect(claimed[0]?.envelope.signature).toBe(decision.envelope.signature)

    const secondPoll = await call(harness, 'GET', `/approval-decisions?installId=${pairing.installId}`, {
      token: pairing.deviceToken,
    })
    expect(bodyOf<{ decisions: RelayDecision[] }>(secondPoll).decisions).toHaveLength(0)

    const wrongInstall = await call(harness, 'GET', '/approval-decisions?installId=install-other', {
      token: pairing.deviceToken,
    })
    expect(bodyOf<{ decisions: RelayDecision[] }>(wrongInstall).decisions).toHaveLength(0)
  })

  test('polling is scoped to the account that owns the decision', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const owner = await withDevice(harness, 'poll-owner@example.com')
    const other = await withDevice(harness, 'poll-other@example.com')

    const link = await createLink(harness, owner)
    const ctx = await context(harness, owner.session, link.id)
    expect((await decide(harness, owner.session, link.id, link.token, ctx.csrfToken)).status).toBe(200)

    const otherPoll = await call(harness, 'GET', `/approval-decisions?installId=${owner.installId}`, {
      token: other.deviceToken,
    })
    expect(otherPoll.status).toBe(200)
    expect(bodyOf<{ decisions: RelayDecision[] }>(otherPoll).decisions).toHaveLength(0)

    const ownerPoll = await call(harness, 'GET', `/approval-decisions?installId=${owner.installId}`, {
      token: owner.deviceToken,
    })
    expect(bodyOf<{ decisions: RelayDecision[] }>(ownerPoll).decisions).toHaveLength(1)
  })

  test('an expired link fails closed and is never auto-approved', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness, 'late@example.com')
    const link = await createLink(harness, pairing)

    harness.clock.advance(25 * 60 * 60 * 1000)
    const session = await login(harness, 'late@example.com')

    const summary = await call(harness, 'GET', `/approval-links/${link.id}?token=${link.token}`)
    expect(bodyOf<ApprovalLinkSummary>(summary).status).toBe('expired')

    const ctx = await context(harness, session, link.id)
    expect(ctx.canDecide).toBe(false)
    expect(ctx.state).toBe('expired')

    const late = await decide(harness, session, link.id, link.token, ctx.csrfToken)
    expect(late.status).toBe(409)
    expect(errorCode(late)).toBe('approval_link_expired')
    expect((await harness.store.findApprovalLinkById(link.id))?.status).toBe('expired')

    const polled = await call(harness, 'GET', `/approval-decisions?installId=${pairing.installId}`, {
      token: pairing.deviceToken,
    })
    expect(bodyOf<{ decisions: RelayDecision[] }>(polled).decisions).toHaveLength(0)
  })

  test('the audit trail records the flow without secrets', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)
    const link = await createLink(harness, pairing)
    const ctx = await context(harness, pairing.session, link.id)
    expect((await decide(harness, pairing.session, link.id, link.token, ctx.csrfToken)).status).toBe(200)

    const events = harness.store.auditLog.map((row) => row.event)
    expect(events).toContain('link.created')
    expect(events).toContain('email.sent')
    expect(events).toContain('link.decided')

    const serialized = JSON.stringify(harness.store.auditLog)
    expect(serialized).not.toContain(link.token)
    expect(serialized).not.toContain('cap-abc123')
    expect(serialized).not.toContain(ctx.csrfToken)
  })

  test('email settings can be saved and a test message sent', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const session = await signup(harness, 'settings@example.com')

    const initial = await call(harness, 'GET', '/approval-email/settings', { token: session.accessToken })
    expect(initial.status).toBe(200)
    const view = bodyOf<ApprovalEmailSettingsView>(initial)
    expect(view.address).toBe('settings@example.com')
    expect(view.channel).toBe('email')
    expect(view.csrfToken.length).toBeGreaterThan(10)

    const saved = await call(harness, 'PUT', '/approval-email/settings', {
      token: session.accessToken,
      headers: { 'x-h1bot-csrf': view.csrfToken },
      body: { address: 'approvals@example.com' },
    })
    expect(saved.status).toBe(200)
    expect(bodyOf<ApprovalEmailSettingsView>(saved).address).toBe('approvals@example.com')

    const noCsrf = await call(harness, 'PUT', '/approval-email/settings', {
      token: session.accessToken,
      body: { address: 'other@example.com' },
    })
    expect(noCsrf.status).toBe(403)

    const csrf = bodyOf<ApprovalEmailSettingsView>(saved).csrfToken
    const sent = await call(harness, 'POST', '/approval-email/test', {
      token: session.accessToken,
      headers: { 'x-h1bot-csrf': csrf },
    })
    expect(sent.status).toBe(200)
    expect(bodyOf<{ sent: boolean; to: string }>(sent)).toEqual({ sent: true, to: 'approvals@example.com' })
    const mail = harness.email.outbox.at(-1)
    expect(mail?.to).toBe('approvals@example.com')
    expect(mail?.text).toContain('test')
    expect(mail?.text).not.toContain('token=')

    // The send rule allows five in the window; the sixth is refused.
    for (let i = 0; i < 4; i += 1) {
      const again = await call(harness, 'POST', '/approval-email/test', {
        token: session.accessToken,
        headers: { 'x-h1bot-csrf': csrf },
      })
      expect(again.status).toBe(200)
    }
    const limited = await call(harness, 'POST', '/approval-email/test', {
      token: session.accessToken,
      headers: { 'x-h1bot-csrf': csrf },
    })
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
  })

  test('link creation is rate limited per device', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)

    for (let i = 0; i < 30; i += 1) {
      await createLink(harness, pairing, { requestId: `req-${i}` })
    }
    const limited = await call(harness, 'POST', '/approval-links', {
      token: pairing.deviceToken,
      body: createBody({ installId: pairing.installId, requestId: 'req-overflow' }),
    })
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
  })

  test('create rejects malformed input and requires a device credential', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness)

    const sessionOnly = await call(harness, 'POST', '/approval-links', {
      token: pairing.session.accessToken,
      body: createBody({ installId: pairing.installId }),
    })
    expect(sessionOnly.status).toBe(401)

    const missingCapability = await call(harness, 'POST', '/approval-links', {
      token: pairing.deviceToken,
      body: createBody({ installId: pairing.installId, capability: undefined }),
    })
    expect(missingCapability.status).toBe(400)
    expect(errorCode(missingCapability)).toBe('invalid_capability')

    const badAction = await call(harness, 'POST', '/approval-links/nope/decisions', {
      token: pairing.session.accessToken,
      body: { action: 'maybe' },
    })
    expect(badAction.status).toBe(400)
    expect(errorCode(badAction)).toBe('invalid_action')
  })

  test('the paired computer can read and change the address without a browser session', async () => {
    const harness = createHarness({ approvalLinks: TEST_APPROVAL_LINKS })
    const pairing = await withDevice(harness, 'desktop@example.com')

    const read = await call(harness, 'GET', '/approval-email', { token: pairing.deviceToken })
    expect(read.status).toBe(200)
    const view = bodyOf<{ address: string; channel: string }>(read)
    expect(view.address).toBe('desktop@example.com')
    expect(view).not.toHaveProperty('csrfToken')

    const saved = await call(harness, 'PUT', '/approval-email', {
      token: pairing.deviceToken,
      body: { address: 'approvals@example.com' },
    })
    expect(saved.status).toBe(200)
    expect(bodyOf<{ address: string }>(saved).address).toBe('approvals@example.com')

    const sent = await call(harness, 'POST', '/approval-email/test-send', {
      token: pairing.deviceToken,
    })
    expect(sent.status).toBe(200)
    expect(harness.email.outbox.at(-1)?.to).toBe('approvals@example.com')

    // A browser session is still held to the CSRF rule on its own route.
    const sessionNoCsrf = await call(harness, 'PUT', '/approval-email/settings', {
      token: pairing.session.accessToken,
      body: { address: 'other@example.com' },
    })
    expect(sessionNoCsrf.status).toBe(403)

    // A browser session cannot use the device routes.
    const sessionOnDevice = await call(harness, 'GET', '/approval-email', {
      token: pairing.session.accessToken,
    })
    expect(sessionOnDevice.status).toBe(401)
  })

  test('the relay is absent when the flag is off', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const created = await call(harness, 'POST', '/approval-links', {
      token: session.accessToken,
      body: createBody(),
    })
    expect(created.status).toBe(404)
    expect(errorCode(created)).toBe('not_found')

    const settings = await call(harness, 'GET', '/approval-email/settings', { token: session.accessToken })
    expect(settings.status).toBe(404)

    const poll = await call(harness, 'GET', '/approval-decisions?installId=install-1', {
      token: session.accessToken,
    })
    expect(poll.status).toBe(404)
  })

  test('a relay without a signing key refuses to create links', async () => {
    const harness = createHarness({ approvalLinks: { enabled: true, signingKey: null } })
    const pairing = await withDevice(harness)

    const created = await call(harness, 'POST', '/approval-links', {
      token: pairing.deviceToken,
      body: createBody({ installId: pairing.installId }),
    })
    expect(created.status).toBe(503)
    expect(errorCode(created)).toBe('approval_relay_unconfigured')
  })
})
