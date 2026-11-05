import { describe, expect, test } from 'bun:test'
import { MemoryStore } from '../src/adapters/memory-store.js'
import type { PairingCodeRecord } from '../src/ports/store.js'
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  generatePairingCode,
  hashPairingCode,
  normalizePairingCode,
} from '../src/security/pairing.js'
import {
  bodyOf,
  call,
  createHarness,
  errorCode,
  mintPairingCode,
  pairDevice,
  signup,
  TEST_PAIRING_SECRET,
  TEST_START,
  type PairingCodeBody,
} from './support/harness.js'

const CODE_TTL_MS = 10 * 60 * 1000
const WRONG_CODE = 'ZZZZZZZZZZ'
const GENERIC_MESSAGE = 'This pairing code is not valid. Start pairing again.'

/** Records what the service hands to the store, to prove only the hash lands there. */
class RecordingStore extends MemoryStore {
  readonly pairingRecords: PairingCodeRecord[] = []

  override async createPairingCode(record: PairingCodeRecord): Promise<void> {
    this.pairingRecords.push(record)
    return super.createPairingCode(record)
  }
}

describe('pairing codes (generator and hash)', () => {
  test('codes are long enough, unambiguous and random', () => {
    expect(PAIRING_CODE_LENGTH).toBeGreaterThanOrEqual(8)
    expect(PAIRING_CODE_ALPHABET).not.toMatch(/[ILOU01]/)

    const codes = new Set<string>()
    for (let index = 0; index < 200; index += 1) codes.add(generatePairingCode())
    expect(codes.size).toBe(200)

    for (const code of codes) {
      expect(code).toHaveLength(PAIRING_CODE_LENGTH)
      for (const character of code) expect(PAIRING_CODE_ALPHABET).toContain(character)
    }
  })

  test('the hash is keyed, deterministic and not the code', () => {
    const code = 'ABCD2345EF'
    const hash = hashPairingCode(TEST_PAIRING_SECRET, code)
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
    expect(hash).not.toContain(code)
    expect(hashPairingCode(TEST_PAIRING_SECRET, code)).toBe(hash)
    expect(hashPairingCode('another-secret', code)).not.toBe(hash)
    expect(hashPairingCode(TEST_PAIRING_SECRET, 'GHJK6789MN')).not.toBe(hash)
  })

  test('typing is forgiving about case, spaces and dashes', () => {
    expect(normalizePairingCode(' abcd-2345 ef ')).toBe('ABCD2345EF')
    expect(hashPairingCode(TEST_PAIRING_SECRET, 'abcd-2345ef')).toBe(hashPairingCode(TEST_PAIRING_SECRET, 'ABCD2345EF'))
  })
})

describe('POST /devices/pairing-codes', () => {
  test('requires a bearer token', async () => {
    const harness = createHarness()
    expect((await call(harness, 'POST', '/devices/pairing-codes')).status).toBe(401)
  })

  test('returns a single-use code with a ten minute expiry', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const result = await call(harness, 'POST', '/devices/pairing-codes', { token: session.accessToken })
    expect(result.status).toBe(201)
    const body = bodyOf<PairingCodeBody>(result)
    expect(Object.keys(body).toSorted()).toEqual(['code', 'expiresAt'])
    expect(body.expiresAt).toBe(TEST_START + CODE_TTL_MS)
    expect(body.code).toHaveLength(PAIRING_CODE_LENGTH)
    expect(normalizePairingCode(body.code)).toBe(body.code)

    const second = await mintPairingCode(harness, session.accessToken)
    expect(second.code).not.toBe(body.code)
  })

  test('the TTL is configurable by environment', async () => {
    const harness = createHarness({ config: { pairingCodeTtlSeconds: 60 } })
    const session = await signup(harness)

    const body = await mintPairingCode(harness, session.accessToken)
    expect(body.expiresAt).toBe(TEST_START + 60_000)
  })

  test('a new code invalidates the older unused ones', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const first = await mintPairingCode(harness, session.accessToken)
    const second = await mintPairingCode(harness, session.accessToken)

    const old = await pairDevice(harness, session.accessToken, first.code, 'Old PC')
    expect(old.status).toBe(400)
    expect(errorCode(old)).toBe('pairing_code_invalid')

    expect((await pairDevice(harness, session.accessToken, second.code, 'New PC')).status).toBe(200)
  })

  test('creation is rate limited per account', async () => {
    const harness = createHarness()
    const first = await signup(harness)
    const second = await signup(harness)

    for (let index = 0; index < 5; index += 1) {
      await mintPairingCode(harness, first.accessToken)
    }

    const limited = await call(harness, 'POST', '/devices/pairing-codes', { token: first.accessToken })
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
    expect(limited.headers.get('retry-after')).toBe('600')

    // A different account on the same IP has its own bucket.
    expect((await call(harness, 'POST', '/devices/pairing-codes', { token: second.accessToken })).status).toBe(201)

    harness.clock.advance(10 * 60 * 1000 + 1)
    expect((await call(harness, 'POST', '/devices/pairing-codes', { token: first.accessToken })).status).toBe(201)
  })
})

describe('POST /device/pair (redemption)', () => {
  test('a code expires ten minutes after it was created', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    harness.clock.advance(CODE_TTL_MS - 1)
    expect((await pairDevice(harness, session.accessToken, code, 'Just in time')).status).toBe(200)

    const fresh = await mintPairingCode(harness, session.accessToken)
    harness.clock.advance(CODE_TTL_MS + 1)
    const late = await pairDevice(harness, session.accessToken, fresh.code, 'Too late')
    expect(late.status).toBe(400)
    expect(errorCode(late)).toBe('pairing_code_invalid')
  })

  test('replay after a successful pairing fails with the generic error', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    expect((await pairDevice(harness, session.accessToken, code, 'First')).status).toBe(200)
    const replay = await pairDevice(harness, session.accessToken, code, 'Second')
    expect(replay.status).toBe(400)
    expect(errorCode(replay)).toBe('pairing_code_invalid')
    expect((replay.body as { message: string }).message).toBe(GENERIC_MESSAGE)
    expect(bodyOf<unknown[]>(await call(harness, 'GET', '/device', { token: session.accessToken }))).toHaveLength(1)
  })

  test('two parallel redemptions of one code: exactly one wins', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    const [a, b] = await Promise.all([
      pairDevice(harness, session.accessToken, code, 'Race A'),
      pairDevice(harness, session.accessToken, code, 'Race B'),
    ])

    const statuses = [a.status, b.status].toSorted()
    expect(statuses).toEqual([200, 400])
    const loser = a.status === 400 ? a : b
    expect(errorCode(loser)).toBe('pairing_code_invalid')
    expect(bodyOf<unknown[]>(await call(harness, 'GET', '/device', { token: session.accessToken }))).toHaveLength(1)
  })

  test('missing, wrong, expired, used and other-account codes are indistinguishable', async () => {
    const harness = createHarness()
    const owner = await signup(harness)
    const other = await signup(harness)

    const otherCode = await mintPairingCode(harness, other.accessToken)
    const ownerCode = await mintPairingCode(harness, owner.accessToken)
    await pairDevice(harness, owner.accessToken, ownerCode.code, 'Used')

    const attempts = [
      await call(harness, 'POST', '/device/pair', { token: owner.accessToken, body: { deviceName: 'PC' } }),
      await call(harness, 'POST', '/device/pair', {
        token: owner.accessToken,
        body: { code: 42, deviceName: 'PC' },
      }),
      await pairDevice(harness, owner.accessToken, WRONG_CODE, 'PC'),
      await pairDevice(harness, owner.accessToken, otherCode.code, 'PC'),
      await pairDevice(harness, owner.accessToken, ownerCode.code, 'PC'),
    ]

    for (const attempt of attempts) {
      expect(attempt.status).toBe(400)
      expect(errorCode(attempt)).toBe('pairing_code_invalid')
      expect((attempt.body as { message: string }).message).toBe(GENERIC_MESSAGE)
    }
  })

  test('failed redemptions are rate limited per IP', async () => {
    let ip = '198.51.100.10'
    const harness = createHarness({ clientIp: () => ip })
    const session = await signup(harness)

    for (let index = 0; index < 10; index += 1) {
      const attempt = await pairDevice(harness, session.accessToken, WRONG_CODE, `PC ${index}`)
      expect(attempt.status).toBe(400)
      expect(errorCode(attempt)).toBe('pairing_code_invalid')
    }

    const limited = await pairDevice(harness, session.accessToken, WRONG_CODE, 'PC 11')
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
    expect(limited.headers.get('retry-after')).toBe('60')

    // Fair code or not, the IP is blocked until the window passes.
    const { code } = await mintPairingCode(harness, session.accessToken)
    expect((await pairDevice(harness, session.accessToken, code, 'Blocked')).status).toBe(429)

    // Another IP is unaffected.
    ip = '198.51.100.11'
    expect((await pairDevice(harness, session.accessToken, code, 'Allowed')).status).toBe(200)

    // And the window rolls over.
    ip = '198.51.100.10'
    harness.clock.advance(60 * 1000 + 1)
    const fresh = await mintPairingCode(harness, session.accessToken)
    expect((await pairDevice(harness, session.accessToken, fresh.code, 'Later')).status).toBe(200)
  })

  test('a successful pairing clears earlier failures for that IP', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    for (let index = 0; index < 5; index += 1) {
      await pairDevice(harness, session.accessToken, WRONG_CODE, 'Nope')
    }
    const { code } = await mintPairingCode(harness, session.accessToken)
    expect((await pairDevice(harness, session.accessToken, code, 'Fine')).status).toBe(200)

    // The bucket was reset, so nine more failures are still allowed.
    for (let index = 0; index < 9; index += 1) {
      expect((await pairDevice(harness, session.accessToken, WRONG_CODE, 'Nope')).status).toBe(400)
    }
  })
})

describe('per-IP limits and proxy headers', () => {
  test('without trusted proxies, X-Forwarded-For cannot choose a rate-limit bucket', async () => {
    const harness = createHarness({ peerAddress: '198.51.100.20' })
    const session = await signup(harness)

    for (let index = 0; index < 10; index += 1) {
      const attempt = await call(harness, 'POST', '/device/pair', {
        token: session.accessToken,
        body: { code: WRONG_CODE, deviceName: `PC ${index}` },
        headers: { 'x-forwarded-for': `10.0.0.${index + 1}` },
      })
      expect(attempt.status).toBe(400)
    }

    // Every attempt claimed a different address, yet they shared one bucket.
    const limited = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: WRONG_CODE, deviceName: 'Blocked' },
      headers: { 'x-forwarded-for': '10.0.0.99' },
    })
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
    expect(limited.headers.get('retry-after')).toBe('60')
  })

  test('behind one trusted proxy, only the address the proxy appended counts', async () => {
    const harness = createHarness({ config: { trustedProxyHops: 1 }, peerAddress: '10.0.0.1' })
    const session = await signup(harness)

    // The caller invents the left entry; the proxy appends the real address.
    for (let index = 0; index < 10; index += 1) {
      const attempt = await call(harness, 'POST', '/device/pair', {
        token: session.accessToken,
        body: { code: WRONG_CODE, deviceName: `PC ${index}` },
        headers: { 'x-forwarded-for': `192.0.2.${index + 1}, 198.51.100.50` },
      })
      expect(attempt.status).toBe(400)
    }

    const sameClient = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: WRONG_CODE, deviceName: 'Blocked' },
      headers: { 'x-forwarded-for': '192.0.2.200, 198.51.100.50' },
    })
    expect(sameClient.status).toBe(429)

    // A different real client still has its own bucket.
    const otherClient = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: WRONG_CODE, deviceName: 'Allowed' },
      headers: { 'x-forwarded-for': '192.0.2.1, 198.51.100.51' },
    })
    expect(otherClient.status).toBe(400)
    expect(errorCode(otherClient)).toBe('pairing_code_invalid')
  })
})

describe('pairing codes at rest and in output', () => {
  test('only the HMAC hash is stored', async () => {
    const store = new RecordingStore()
    const harness = createHarness({ store })
    const session = await signup(harness)

    const first = await mintPairingCode(harness, session.accessToken)
    const second = await mintPairingCode(harness, session.accessToken)

    expect(store.pairingRecords).toHaveLength(2)
    for (const record of store.pairingRecords) {
      expect(record.codeHash).toMatch(/^[a-f0-9]{64}$/)
      expect(record.accountId).toBe(session.accountId)
      expect(record.usedAt).toBeNull()
    }
    expect(store.pairingRecords[0]?.codeHash).toBe(hashPairingCode(TEST_PAIRING_SECRET, first.code))
    expect(store.pairingRecords[1]?.codeHash).toBe(hashPairingCode(TEST_PAIRING_SECRET, second.code))

    const dumped = JSON.stringify(store.pairingRecords)
    expect(dumped).not.toContain(first.code)
    expect(dumped).not.toContain(second.code)
  })

  test('the code never appears in error bodies or reported errors', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)
    await pairDevice(harness, session.accessToken, code, 'First')

    const replay = await pairDevice(harness, session.accessToken, code, 'Second')
    expect(JSON.stringify(replay.body)).not.toContain(code)

    for (let index = 0; index < 11; index += 1) {
      const blocked = await pairDevice(harness, session.accessToken, WRONG_CODE, 'Spam')
      expect(JSON.stringify(blocked.body)).not.toContain(WRONG_CODE)
      expect(JSON.stringify(blocked.body)).not.toContain(code)
    }

    // Nothing unexpected was reported, so nothing was logged with a code in it.
    expect(harness.errors).toEqual([])
  })
})
