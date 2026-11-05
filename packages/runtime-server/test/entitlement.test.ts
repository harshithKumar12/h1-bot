import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Entitlement } from '@h1bot/contracts'
import { ControlPlaneClient, EntitlementService } from '../src/index.js'
import { testEntitlement, writeEntitlementCache } from './helpers.js'

function tempCache(): string {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-ent-'))
  return join(dir, 'entitlement-cache.json')
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface FakeApiOptions {
  readonly entitlement?: Entitlement
  readonly fail?: boolean
  readonly status?: number
  readonly code?: string
}

function fakeApi(options: FakeApiOptions = {}): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    calls.push(`${url.pathname}`)
    if (options.fail === true) throw new TypeError('fetch failed')
    if (options.status !== undefined && options.status >= 400) {
      return json({ error: { code: options.code ?? 'server_error' } }, options.status)
    }
    if (url.pathname === '/entitlement') return json(options.entitlement ?? testEntitlement())
    if (url.pathname === '/account') return json({ email: 'ada@example.com', name: 'Ada Rao' })
    if (url.pathname === '/device') return json([{ id: 'dev_1' }, { id: 'dev_2' }])
    if (url.pathname === '/devices/pairing-codes') return json({ code: '123456', expiresAt: Date.now() + 60_000 })
    return json({ error: { code: 'not_found' } }, 404)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function service(
  cachePath: string,
  overrides: {
    client?: ControlPlaneClient | null
    now?: number
    accountId?: string | null
    offlineGraceMs?: number
    ttlMs?: number
    entitlement?: Entitlement
    fail?: boolean
    status?: number
    code?: string
  } = {},
): EntitlementService {
  const now = overrides.now ?? 1_000_000
  if (overrides.entitlement !== undefined) {
    writeEntitlementCache(cachePath, overrides.entitlement, now)
  }
  const client =
    overrides.client === null
      ? null
      : new ControlPlaneClient({
          baseUrl: 'http://control.test',
          token: 'cp_secret_token',
          fetchImpl: fakeApi({
            entitlement: overrides.entitlement ?? testEntitlement(),
            fail: overrides.fail ?? false,
            ...(overrides.status === undefined ? {} : { status: overrides.status }),
            ...(overrides.code === undefined ? {} : { code: overrides.code }),
          }).fetchImpl,
        })
  return new EntitlementService({
    accountId: overrides.accountId ?? 'acct_test',
    client,
    cachePath,
    now: () => now,
    ttlMs: overrides.ttlMs ?? 60_000,
    offlineGraceMs: overrides.offlineGraceMs ?? 24 * 60 * 60 * 1000,
  })
}

describe('EntitlementService (A7/G11/D13)', () => {
  test('reads the last cached plan, account and device count', async () => {
    const path = tempCache()
    const now = 1_000_000
    writeEntitlementCache(path, testEntitlement({}, now), now)
    const entitlements = service(path, { now, client: null })
    const snapshot = await entitlements.snapshot()
    expect(snapshot.accountId).toBe('acct_test')
    expect(snapshot.entitlement?.plan).toBe('monthly')
    expect(snapshot.account).toEqual({ email: 'ada@example.com', name: 'Ada Rao' })
    expect(snapshot.devices).toBe(2)
    expect(snapshot.stale).toBe(false)
    rmSync(join(path, '..'), { recursive: true, force: true })
  })

  test('blocks a new bot at the plan allowance (botsUsed and local bots)', async () => {
    const now = 1_000_000
    const atLimit = service(tempCache(), {
      now,
      entitlement: testEntitlement({ botLimit: 2, botsUsed: 2 }, now),
    })
    const blocked = await atLimit.checkCreateBot(0)
    expect(blocked.allowed).toBe(false)
    expect(blocked.code).toBe('bot_limit_reached')
    expect(blocked.reason).toContain('2 bots')

    const locallyFull = service(tempCache(), {
      now,
      entitlement: testEntitlement({ botLimit: 2, botsUsed: 0 }, now),
    })
    const blockedLocal = await locallyFull.checkCreateBot(2)
    expect(blockedLocal.allowed).toBe(false)
    expect(blockedLocal.code).toBe('bot_limit_reached')

    const allowed = await locallyFull.checkCreateBot(1)
    expect(allowed.allowed).toBe(true)
    expect(allowed.code).toBeNull()
  })

  test('blocks new bots and tasks when the plan has ended, but keeps history readable', async () => {
    const now = 1_000_000
    const expired = service(tempCache(), {
      now,
      entitlement: testEntitlement({ status: 'expired', periodEndsAt: now - 1 }, now),
    })
    const bot = await expired.checkCreateBot(0)
    const task = await expired.checkStartTask()
    expect(bot.allowed).toBe(false)
    expect(bot.code).toBe('plan_expired')
    expect(task.allowed).toBe(false)
    expect(task.code).toBe('plan_expired')
    // Reading the plan is not gated.
    expect((await expired.snapshot()).entitlement?.status).toBe('expired')
  })

  test('reports an unpaired desktop honestly and refuses to invent a plan', async () => {
    const now = 1_000_000
    const unpaired = service(tempCache(), { now, client: null })
    expect(await unpaired.checkStartTask()).toMatchObject({
      allowed: false,
      code: 'control_plane_unconfigured',
    })
    const snapshot = await unpaired.snapshot()
    expect(snapshot.online).toBe(false)
    expect(snapshot.error?.code).toBe('control_plane_unconfigured')
    expect(await unpaired.refresh()).toBeNull()
  })

  test('refresh fetches the plan, account and devices and caches them', async () => {
    const path = tempCache()
    const now = 1_000_000
    const entitlements = service(path, { now, entitlement: testEntitlement({}, now) })
    const plan = await entitlements.refresh()
    expect(plan?.accountId).toBe('acct_test')
    const snapshot = await entitlements.snapshot()
    expect(snapshot.online).toBe(true)
    expect(snapshot.error).toBeNull()
    expect(snapshot.devices).toBe(2)
    const cached = JSON.parse(readFileSync(path, 'utf8')) as { fetchedAt: number; devices: number }
    expect(cached.fetchedAt).toBe(now)
    expect(cached.devices).toBe(2)
    rmSync(join(path, '..'), { recursive: true, force: true })
  })

  test('a failed refresh keeps the cached plan inside the offline grace window', async () => {
    const path = tempCache()
    const now = 1_000_000
    writeEntitlementCache(path, testEntitlement({}, now - 120_000), now - 120_000)
    const entitlements = service(path, { now, fail: true })
    const check = await entitlements.checkStartTask()
    expect(check.allowed).toBe(true)
    const snapshot = await entitlements.snapshot()
    expect(snapshot.online).toBe(false)
    expect(snapshot.stale).toBe(true)
    expect(snapshot.error?.code).toBe('control_plane_unreachable')
    expect(entitlements.connectivity()).toEqual({
      online: false,
      leaseExpiresAt: now - 120_000 + 24 * 60 * 60 * 1000,
    })
    rmSync(join(path, '..'), { recursive: true, force: true })
  })

  test('blocks new work once the offline grace window has ended', async () => {
    const now = 1_000_000
    const path = tempCache()
    const stale = now - 25 * 60 * 60 * 1000
    writeEntitlementCache(path, testEntitlement({}, stale), stale)
    const entitlements = service(path, { now, fail: true })
    const check = await entitlements.checkStartTask()
    expect(check.allowed).toBe(false)
    expect(check.code).toBe('control_plane_unreachable')
    expect(check.reason).toContain('could not be reached')
    rmSync(join(path, '..'), { recursive: true, force: true })
  })

  test('rejects a plan that belongs to a different account', async () => {
    const path = tempCache()
    const now = 1_000_000
    const entitlements = service(path, {
      now,
      accountId: 'acct_other',
      entitlement: testEntitlement({ accountId: 'acct_test' }, now),
    })
    expect(await entitlements.refresh()).toBeNull()
    const snapshot = await entitlements.snapshot()
    expect(snapshot.online).toBe(false)
    expect(snapshot.error?.code).toBe('control_plane_account_mismatch')
    rmSync(join(path, '..'), { recursive: true, force: true })
  })

  test('surfaces a control-plane refusal code without leaking its token', async () => {
    const path = tempCache()
    const now = 1_000_000
    const entitlements = service(path, { now, status: 401, code: 'control_plane_unauthorized' })
    expect(await entitlements.refresh()).toBeNull()
    const snapshot = await entitlements.snapshot()
    expect(snapshot.error?.code).toBe('control_plane_unauthorized')
    expect(JSON.stringify(snapshot)).not.toContain('cp_secret_token')
  })
})
