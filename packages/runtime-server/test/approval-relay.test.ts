import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import {
  SECRET_KEYS,
  type ApprovalOutcome,
  type ApprovalRequestRecord,
  type TaskId,
} from '@h1bot/contracts'
import { InMemorySecretStore } from '@h1bot/safety'
import {
  ApprovalRelay,
  approvalCapability,
  decisionPayload,
  isRelayEnvelope,
  type RelayDecisionEnvelope,
} from '../src/approval-relay.js'
import { SettingsStore } from '../src/settings.js'

/**
 * The desktop's half of the relay (A1). These tests treat the control plane as
 * hostile: it may deliver a forged, replayed, misdirected or expired decision,
 * and none of them may reach `decide`.
 */

const SIGNING_KEY = 'test-approval-capability-key-0123456789'
const DEVICE_TOKEN = 'device-credential-1234567890abcdef'

interface KeyPair {
  readonly privateKey: KeyObject
  readonly publicKey: string
}

function makeKeys(): KeyPair {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }
}

function request(overrides: Partial<ApprovalRequestRecord> = {}): ApprovalRequestRecord {
  const createdAt = 1_000
  return {
    id: 'req-1',
    taskId: 'task-1',
    botId: 'bot-1',
    tool: 'email.send',
    args: { recipient: 'customer@example.test', body: 'raw message body must not travel' },
    argsHash: 'args-hash-1',
    tier: 'tier2',
    riskSummary: 'Leaves the machine',
    proposedOutcome: 'Send one email',
    reason: 'external side effect',
    status: 'pending',
    mandatory: true,
    createdAt,
    expiresAt: createdAt + 60 * 60_000,
    escalationLevel: 0,
    idempotencyKey: 'idem-1',
    ...overrides,
  }
}

interface DecisionCall {
  readonly taskId: TaskId
  readonly requestId: string
  readonly outcome: ApprovalOutcome
  readonly decidedBy?: string
  readonly reason?: string
}

function fakeApprovals(record: ApprovalRequestRecord | null) {
  const calls: DecisionCall[] = []
  return {
    calls,
    get: async (requestId: string): Promise<ApprovalRequestRecord | null> =>
      record !== null && record.id === requestId ? record : null,
    decide: async (
      taskId: TaskId,
      requestId: string,
      outcome: ApprovalOutcome,
      decidedBy?: string,
      reason?: string,
    ): Promise<ApprovalRequestRecord> => {
      calls.push({ taskId, requestId, outcome, decidedBy, reason })
      return record ?? request()
    },
  }
}

interface StubCall {
  readonly method: string
  readonly path: string
  readonly url: string
  readonly headers: Record<string, string>
  readonly body: unknown
}

/**
 * One scripted transport. `handler` returns `[status, body]`; the default only
 * answers the create call so an unrelated request fails loudly.
 */
function stubFetch(
  handler: (call: StubCall) => [number, unknown] | Promise<[number, unknown]> = () => [404, {}],
) {
  const calls: StubCall[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value
    }
    const call: StubCall = {
      method: init?.method ?? 'GET',
      path: new URL(url).pathname,
      url,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    const [status, payload] = await handler(call)
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

interface Fixture {
  readonly relay: ApprovalRelay
  readonly settings: SettingsStore
  readonly secrets: InMemorySecretStore
  readonly keys: KeyPair
  readonly calls: StubCall[]
  readonly approvals: ReturnType<typeof fakeApprovals>
}

function fixture(options: {
  record?: ApprovalRequestRecord | null
  handler?: (call: StubCall) => [number, unknown] | Promise<[number, unknown]>
  now?: number
  publicKey?: string
} = {}): Fixture {
  const keys = makeKeys()
  const settings = new SettingsStore(':memory:')
  const secrets = new InMemorySecretStore()
  const transport = stubFetch(options.handler)
  const approvals = fakeApprovals(options.record === undefined ? request() : options.record)
  const relay = new ApprovalRelay({
    baseUrl: 'https://api.h1bot.test',
    publicKey: options.publicKey ?? keys.publicKey,
    signingKey: SIGNING_KEY,
    settings,
    secrets,
    approvals,
    now: () => options.now ?? 2_000,
    fetchImpl: transport.fetchImpl,
  })
  return { relay, settings, secrets, keys, calls: transport.calls, approvals }
}

async function withToken(f: Fixture): Promise<void> {
  await f.secrets.set(SECRET_KEYS.deviceToken, DEVICE_TOKEN)
}

/** The relay's create answer; ids and expiry are the ones the desktop stores. */
function created(expiresAt = 3_000 + 60 * 60_000, emailSent = true): [number, unknown] {
  return [
    201,
    {
      id: 'link-1',
      requestId: 'req-1',
      installId: 'install',
      url: 'https://h1bot.test/#/approval/link-1?token=t',
      token: 't',
      status: 'pending',
      createdAt: 2_000,
      expiresAt,
      emailedTo: 'owner@example.test',
      emailSent,
      resent: false,
    },
  ]
}

function envelopeFor(f: Fixture, overrides: Partial<RelayDecisionEnvelope> = {}): RelayDecisionEnvelope {
  const base: RelayDecisionEnvelope = {
    requestId: 'req-1',
    installId: f.relay.installId,
    deviceId: 'web:account-1',
    action: 'approve',
    decidedAt: 2_100,
    nonce: 'nonce-1',
    expiresAt: 2_500,
    signature: '',
    linkId: 'link-1',
    capability: approvalCapability(SIGNING_KEY, {
      installId: f.relay.installId,
      requestId: 'req-1',
      argsHash: 'args-hash-1',
    }),
    argsHash: 'args-hash-1',
  }
  const merged = { ...base, ...overrides }
  const signature = sign(null, Buffer.from(decisionPayload(merged), 'utf8'), f.keys.privateKey).toString(
    'base64url',
  )
  return { ...merged, signature: overrides.signature ?? signature }
}

describe('desktop approval relay', () => {
  test('registers a link with a redacted summary and remembers the binding', async () => {
    const f = fixture({ handler: () => created() })
    await withToken(f)

    expect(await f.relay.ensure(request())).toBe(true)
    const post = f.calls.at(-1)
    expect(post?.method).toBe('POST')
    expect(post?.path).toBe('/approval-links')
    expect(post?.headers.authorization).toBe(`Bearer ${DEVICE_TOKEN}`)

    const body = post?.body as Record<string, unknown>
    expect(body.requestId).toBe('req-1')
    expect(body.argsHash).toBe('args-hash-1')
    expect(typeof body.capability).toBe('string')
    expect(body.title).toContain('email.send')
    expect(body.tool).toBe('email.send')
    expect(body.keyArgs).toEqual({ recipient: 'customer@example.test' })
    // The raw argument body and the device credential never travel to a summary.
    expect(JSON.stringify(body)).not.toContain('raw message body')
    expect(JSON.stringify(body)).not.toContain(DEVICE_TOKEN)
    expect(post?.url).not.toContain(DEVICE_TOKEN)

    // A second tick does not create a second link or a second email.
    expect(await f.relay.ensure(request())).toBe(false)
    expect(f.calls).toHaveLength(1)

    // The install id is persisted, so a restart keeps the same identity.
    expect(f.settings.read('approval.relay.installId')).toBe(f.relay.installId)
    expect(f.relay.installId).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('retries registration when the relay could not send the email', async () => {
    let attempts = 0
    const f = fixture({
      handler: () => {
        attempts += 1
        return created(undefined, attempts > 1)
      },
    })
    await withToken(f)

    // The first tick stores nothing, so the same request is tried again.
    expect(await f.relay.ensure(request())).toBe(false)
    expect(f.settings.read('approval.relay.link:req-1')).toBeNull()

    expect(await f.relay.ensure(request())).toBe(true)
    expect(f.calls).toHaveLength(2)
    expect(f.settings.read('approval.relay.link:req-1')).toMatchObject({ linkId: 'link-1' })

    // Once the mail is sent the binding is kept and nothing is re-posted.
    expect(await f.relay.ensure(request())).toBe(false)
    expect(f.calls).toHaveLength(2)
  })

  test('applies a signed decision through the same local decide path', async () => {
    const f = fixture({
      handler: (call) => (call.method === 'POST' ? created() : [404, {}]),
    })
    await withToken(f)
    await f.relay.ensure(request())

    const decision = envelopeFor(f)
    expect(await f.relay.applyQueued([{ linkId: 'link-1', requestId: 'req-1', outcome: 'approved', envelope: decision }])).toBe(1)
    expect(f.approvals.calls).toHaveLength(1)
    expect(f.approvals.calls[0]).toMatchObject({
      taskId: 'task-1',
      requestId: 'req-1',
      outcome: 'approved',
      decidedBy: 'email:web:account-1',
    })

    // Replay of the same decision is inert: the link was consumed.
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: decision }])).toBe(0)
    expect(f.approvals.calls).toHaveLength(1)
  })

  test('refuses a decision with a tampered signature', async () => {
    const f = fixture({
      handler: (call) => (call.method === 'POST' ? created() : [200, []]),
    })
    await withToken(f)
    await f.relay.ensure(request())

    // Flip one byte of the signature: the payload is untouched, so only the
    // Ed25519 check can catch it.
    const good = envelopeFor(f)
    const tampered = Buffer.from(good.signature, 'base64url')
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    expect(
      await f.relay.applyQueued([
        { linkId: 'link-1', envelope: { ...good, signature: tampered.toString('base64url') } },
      ]),
    ).toBe(0)
    expect(f.approvals.calls).toHaveLength(0)
  })

  test('refuses a decision whose arguments changed', async () => {
    const f = fixture({ handler: (call) => (call.method === 'POST' ? created() : [200, []]) })
    await withToken(f)
    await f.relay.ensure(request())

    // Signed by the relay, but for a different args hash.
    const wrongArgs = envelopeFor(f, { argsHash: 'args-hash-evil' })
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: wrongArgs }])).toBe(0)
    expect(f.approvals.calls).toHaveLength(0)
  })

  test('refuses a decision for another install or another device class', async () => {
    const f = fixture({ handler: (call) => (call.method === 'POST' ? created() : [200, []]) })
    await withToken(f)
    await f.relay.ensure(request())

    const otherInstall = envelopeFor(f, { installId: 'another-install' })
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: otherInstall }])).toBe(0)

    const otherDevice = envelopeFor(f, { deviceId: 'device:someone-else' })
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: otherDevice }])).toBe(0)
    expect(f.approvals.calls).toHaveLength(0)
  })

  test('refuses an expired envelope and an expired link', async () => {
    const f = fixture({ handler: (call) => (call.method === 'POST' ? created() : [200, []]) })
    await withToken(f)
    await f.relay.ensure(request())

    const stale = envelopeFor(f, { expiresAt: 1_999 })
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: stale }])).toBe(0)

    // A link the relay shortened past its own deadline is not honoured either.
    const expiredLink = fixture({
      handler: (call) => (call.method === 'POST' ? created(2_500) : [404, {}]),
      now: 3_000,
    })
    await withToken(expiredLink)
    await expiredLink.relay.ensure(request())
    const fresh = envelopeFor(expiredLink)
    expect(await expiredLink.relay.applyQueued([{ linkId: 'link-1', envelope: fresh }])).toBe(0)
    expect(expiredLink.approvals.calls).toHaveLength(0)
  })

  test('refuses a capability this computer did not mint', async () => {
    const f = fixture({ handler: (call) => (call.method === 'POST' ? created() : [200, []]) })
    await withToken(f)
    await f.relay.ensure(request())

    const forged = envelopeFor(f, {
      capability: approvalCapability('a-different-signing-key-0000000000', {
        installId: f.relay.installId,
        requestId: 'req-1',
        argsHash: 'args-hash-1',
      }),
    })
    expect(await f.relay.applyQueued([{ linkId: 'link-1', envelope: forged }])).toBe(0)
    expect(f.approvals.calls).toHaveLength(0)
  })

  test('does not create a link for a request that is already decided or about to expire', async () => {
    const f = fixture({ handler: () => created() })
    await withToken(f)

    expect(await f.relay.ensure(request({ status: 'approved' }))).toBe(false)
    expect(await f.relay.ensure(request({ expiresAt: 2_030 }))).toBe(false)
    expect(f.calls).toHaveLength(0)
  })

  test('reads, saves and tests the approval address with the device credential', async () => {
    const f = fixture({
      handler: (call) => {
        if (call.method === 'GET' && call.path === '/approval-email') {
          return [200, { address: 'owner@example.test', channel: 'email', updatedAt: 7 }]
        }
        if (call.method === 'PUT' && call.path === '/approval-email') {
          const address = (call.body as { address: string }).address
          return [200, { address, channel: 'email', updatedAt: 8 }]
        }
        if (call.method === 'POST' && call.path === '/approval-email/test-send') {
          return [200, { sent: true, to: 'owner@example.test' }]
        }
        return [404, {}]
      },
    })
    await withToken(f)

    expect(await f.relay.readSettings()).toEqual({
      address: 'owner@example.test',
      channel: 'email',
      updatedAt: 7,
      ready: true,
    })
    expect(await f.relay.saveAddress('new@example.test')).toMatchObject({ address: 'new@example.test' })
    expect(await f.relay.sendTest()).toEqual({ sent: true, to: 'owner@example.test' })

    for (const call of f.calls) {
      expect(call.headers.authorization).toBe(`Bearer ${DEVICE_TOKEN}`)
      expect(call.url).not.toContain(DEVICE_TOKEN)
    }
  })

  test('an unpaired computer fails closed with a clear code', async () => {
    const f = fixture()
    const error = await f.relay.readSettings().catch((value: unknown) => value)
    expect(error).toMatchObject({ code: 'approval_relay_unpaired', status: 409 })
  })

  test('an invalid address is refused before any network call', async () => {
    const f = fixture()
    await withToken(f)
    const error = await f.relay.saveAddress('not-an-address').catch((value: unknown) => value)
    expect(error).toMatchObject({ code: 'invalid_approval_email', status: 400 })
    expect(f.calls).toHaveLength(0)
  })

  test('the canonical payload is byte-stable', () => {
    const envelope: RelayDecisionEnvelope = {
      requestId: 'r',
      installId: 'i',
      deviceId: 'web:a',
      action: 'reject',
      decidedAt: 1,
      nonce: 'n',
      expiresAt: 2,
      signature: 'sig',
      linkId: 'l',
      capability: 'c',
      argsHash: 'h',
    }
    expect(decisionPayload(envelope)).toBe(
      ['h1bot.approval-decision.v1', 'c', 'h', 'l', 'r', 'i', 'web:a', 'reject', '1', 'n', '2'].join('\n'),
    )
    expect(isRelayEnvelope(envelope)).toBe(true)
    expect(isRelayEnvelope({ ...envelope, action: 'maybe' })).toBe(false)
  })
})
