import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SECRET_KEYS, type Entitlement } from '@h1bot/contracts'
import { createTestServer, testEntitlement, type TestServer } from './helpers.js'

/**
 * Pairing (K3/D11) through the loopback runtime.
 *
 * A fake control plane stands in for apps/api: it owns the one-time code, the
 * device credential and the entitlement. Nothing here touches the network.
 */

interface PairingStatusBody {
  readonly state: string
  readonly paired: boolean
  readonly accountId: string | null
  readonly credentialExpiresAt: number | null
  readonly error: { readonly code: string; readonly message: string } | null
}

interface FakeControlPlaneOptions {
  readonly accountId?: string
  /** The only code this control plane will redeem. */
  readonly code?: string
  /** Answer `/entitlement` with 401 (a revoked computer). */
  readonly revoked?: boolean
  /** Fail every request after the pair call (the API went away). */
  readonly offlineAfterPair?: boolean
  /** What `/entitlement` returns once paired. */
  readonly entitlement?: Partial<Entitlement>
}

interface FakeControlPlane {
  readonly fetchImpl: typeof fetch
  readonly paths: string[]
  readonly codes: string[]
  readonly authorizations: (string | null)[]
  readonly credential: string
  revoke(): void
}

const CREDENTIAL = 'device_credential_for_tests_0123456789'

/** Mirrors `apps/api`: the code is case-insensitive and ignores spaces/dashes. */
function canonicalCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase()
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function fakeControlPlane(options: FakeControlPlaneOptions = {}): FakeControlPlane {
  const paths: string[] = []
  const codes: string[] = []
  const authorizations: (string | null)[] = []
  const accountId = options.accountId ?? 'acct_paired'
  const validCode = options.code ?? 'ABCD2345EF'
  let revoked = options.revoked === true
  let paired = false

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const authorization = new Headers(init?.headers).get('authorization')
    paths.push(url.pathname)
    authorizations.push(authorization)
    if (paired && options.offlineAfterPair === true) throw new TypeError('fetch failed')

    if (url.pathname === '/device/pair') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { code?: string }
      const code = canonicalCode(body.code ?? '')
      codes.push(code)
      if (paired || code !== validCode) {
        // The contract's `ApiError` is flat: `{ code, message }`.
        return jsonResponse(
          { code: 'pairing_code_invalid', message: 'This pairing code is not valid.' },
          400,
        )
      }
      paired = true
      return jsonResponse({
        id: 'dev_paired_1',
        name: 'Studio PC',
        createdAt: Date.now(),
        credential: CREDENTIAL,
        credentialExpiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      })
    }

    if (authorization !== `Bearer ${CREDENTIAL}` || revoked) {
      return jsonResponse(
        { code: 'device_revoked', message: 'This computer is no longer authorized.' },
        401,
      )
    }
    if (url.pathname === '/entitlement') {
      return jsonResponse(testEntitlement({ accountId, ...options.entitlement }))
    }
    if (url.pathname === '/account') return jsonResponse({ email: 'ada@example.com', name: 'Ada Rao' })
    if (url.pathname === '/device') return jsonResponse([{ id: 'dev_paired_1' }])
    return jsonResponse({ code: 'not_found', message: 'No such endpoint.' }, 404)
  }) as typeof fetch

  return {
    fetchImpl,
    paths,
    codes,
    authorizations,
    credential: CREDENTIAL,
    revoke: () => {
      revoked = true
    },
  }
}

async function withServer(
  options: Parameters<typeof createTestServer>[0],
  run: (server: TestServer) => Promise<void>,
): Promise<void> {
  const server = await createTestServer(options)
  try {
    await run(server)
  } finally {
    await server.close()
  }
}

/**
 * Removes a temporary data directory.
 *
 * `bun:sqlite` on Windows keeps a file handle open until unreferenced
 * statements are collected, even after `close()`. Forcing a collection lets the
 * directory be deleted now instead of leaving it to the OS temp cleaner.
 */
function removeTemp(dir: string): void {
  Bun.gc(true)
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
}

describe('device pairing (K3/D11)', () => {
  test('an unpaired computer reports unpaired and stores no credential', async () => {
    await withServer({ entitlement: null }, async (server) => {
      const status = await server.json<PairingStatusBody>('GET', '/api/pairing/status')
      expect(status.state).toBe('unpaired')
      expect(status.paired).toBe(false)
      expect(status.credentialExpiresAt).toBeNull()
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBeNull()
    })
  })

  test('redeems a website code, stores the credential and loads the plan', async () => {
    const control = fakeControlPlane()
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const status = await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', {
        code: 'abcd-2345-ef',
        deviceName: 'Studio PC',
        platform: 'windows',
      })
      expect(status.state).toBe('paired')
      expect(status.paired).toBe(true)
      expect(status.accountId).toBe('acct_paired')
      expect(status.credentialExpiresAt).toBeGreaterThan(Date.now())

      // The credential lives in the secret store, never in a response.
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBe(CREDENTIAL)
      expect(JSON.stringify(status)).not.toContain(CREDENTIAL)

      // The code went to the control plane canonicalised and unauthenticated:
      // the app has no session, the single-use code is the proof.
      expect(control.codes).toEqual(['ABCD2345EF'])
      expect(control.authorizations[control.paths.indexOf('/device/pair')]).toBeNull()

      // The plan was fetched with the new credential.
      const plan = await server.json<{ entitlement: { plan: string } | null; online: boolean }>(
        'GET',
        '/api/entitlement?fresh=1',
      )
      expect(plan.online).toBe(true)
      expect(plan.entitlement?.plan).toBe('monthly')
    })
  })

  test('an expired or unknown code pairs nothing and keeps the computer unpaired', async () => {
    const control = fakeControlPlane({ code: 'ZZZZ999999' })
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const response = await server.request('POST', '/api/pairing/redeem', {
        code: 'EXPIRED123',
        deviceName: 'Studio PC',
      })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'pairing_code_invalid',
      )

      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBeNull()
      expect((await server.json<PairingStatusBody>('GET', '/api/pairing/status')).state).toBe(
        'unpaired',
      )
    })
  })

  test('a code can be redeemed once: the replay leaves the first pairing intact', async () => {
    const control = fakeControlPlane()
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const first = await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', {
        code: 'ABCD2345EF',
        deviceName: 'Studio PC',
      })
      expect(first.state).toBe('paired')

      const replay = await server.request('POST', '/api/pairing/redeem', {
        code: 'ABCD2345EF',
        deviceName: 'Second PC',
      })
      expect(replay.status).toBe(400)
      // A failed replay never replaces the working credential.
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBe(CREDENTIAL)
    })
  })

  test('a code minted for another account never pairs this computer', async () => {
    // apps/api binds a code to the account that minted it; anything else is the
    // same generic failure, so this runtime sees exactly this.
    const control = fakeControlPlane({ code: 'ZZZZ999999' })
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const response = await server.request('POST', '/api/pairing/redeem', {
        code: 'ABCD2345EF',
        deviceName: 'Studio PC',
      })
      expect(response.status).toBe(400)
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBeNull()
      expect((await server.json<PairingStatusBody>('GET', '/api/pairing/status')).state).toBe(
        'unpaired',
      )
    })
  })

  test('a revoked computer loses its credential on the next probe', async () => {
    const control = fakeControlPlane()
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      expect(
        (await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', { code: 'ABCD2345EF' }))
          .state,
      ).toBe('paired')

      control.revoke()
      const status = await server.json<PairingStatusBody>('POST', '/api/pairing/retry')
      expect(status.state).toBe('revoked')
      expect(status.paired).toBe(false)
      // The control plane said 401; the local status reports the durable
      // outcome (`device_revoked`), not the transient transport error.
      expect(status.error?.code).toBe('device_revoked')

      // The credential is gone, so nothing can keep retrying with it.
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBeNull()
      expect((await server.json<PairingStatusBody>('GET', '/api/pairing/status')).state).toBe(
        'revoked',
      )
    })
  })

  test('an unreachable control plane is offline, never "plan ended"', async () => {
    const control = fakeControlPlane({ offlineAfterPair: true })
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const status = await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', {
        code: 'ABCD2345EF',
      })
      // The credential is stored before the plan probe, so pairing survives an
      // API outage; the state is offline, not unpaired and not expired.
      expect(status.state).toBe('offline')
      expect(status.paired).toBe(true)
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBe(CREDENTIAL)

      const plan = await server.json<{ online: boolean; entitlement: unknown; error: { code: string } }>(
        'GET',
        '/api/entitlement?fresh=1',
      )
      expect(plan.online).toBe(false)
      expect(plan.entitlement).toBeNull()
      expect(plan.error.code).toBe('control_plane_unreachable')

      // Retrying while still offline keeps the credential instead of dropping it.
      expect((await server.json<PairingStatusBody>('POST', '/api/pairing/retry')).state).toBe(
        'offline',
      )
      expect(await server.secrets.get(SECRET_KEYS.deviceToken)).toBe(CREDENTIAL)
    })
  })

  test('an expired plan is reported as expired, and the computer stays paired', async () => {
    const now = Date.now()
    const control = fakeControlPlane({
      entitlement: { status: 'expired', periodEndsAt: now - 1 },
    })
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null, now }, async (server) => {
      const status = await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', {
        code: 'ABCD2345EF',
      })
      expect(status.state).toBe('paired')
      const plan = await server.json<{ entitlement: { status: string } | null }>(
        'GET',
        '/api/entitlement',
      )
      expect(plan.entitlement?.status).toBe('expired')
    })
  })

  test('the legacy code route refuses: only the website mints codes', async () => {
    const control = fakeControlPlane()
    await withServer({ fetchImpl: control.fetchImpl, entitlement: null }, async (server) => {
      const unpaired = await server.request('POST', '/api/pairing-code')
      expect(unpaired.status).toBe(409)
      expect(((await unpaired.json()) as { error: { code: string } }).error.code).toBe(
        'control_plane_unconfigured',
      )

      await server.json<PairingStatusBody>('POST', '/api/pairing/redeem', { code: 'ABCD2345EF' })
      const paired = await server.request('POST', '/api/pairing-code')
      expect(paired.status).toBe(409)
      expect(((await paired.json()) as { error: { code: string } }).error.code).toBe(
        'pairing_code_requires_website',
      )
    })
  })
})

describe('runtime settings (SQLite)', () => {
  test('endpoint, model and permission persist across a relaunch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-settings-'))
    const dbPath = join(dir, 'h1bot.db')
    const expected = {
      endpoint: 'https://api.example.test',
      model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
      permissionLevel: 'workspace_write',
    }
    try {
      await withServer({ entitlement: null, dbPath }, async (server) => {
        const empty = await server.json<Record<string, unknown>>('GET', '/api/settings')
        expect(empty).toEqual({ endpoint: null, model: null, permissionLevel: null })

        const saved = await server.json<Record<string, unknown>>('PATCH', '/api/settings', {
          endpoint: 'https://api.example.test/',
          model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
          permissionLevel: 'workspace_write',
        })
        expect(saved).toEqual(expected)
      })

      // Relaunch: a brand-new server over the same database file.
      await withServer({ entitlement: null, dbPath }, async (server) => {
        expect(await server.json<Record<string, unknown>>('GET', '/api/settings')).toEqual(expected)
      })
    } finally {
      removeTemp(dir)
    }
  })

  test('rejects invalid settings instead of storing them', async () => {
    await withServer({ entitlement: null }, async (server) => {
      const cases: [Record<string, unknown>, string][] = [
        [{ endpoint: 'https://user:pass@api.example.test' }, 'invalid_endpoint'],
        [{ endpoint: 'not a url' }, 'invalid_endpoint'],
        [{ model: { provider: '' } }, 'invalid_model'],
        [{ permissionLevel: 'anything' }, 'invalid_permission_level'],
      ]
      for (const [patch, code] of cases) {
        const response = await server.request('PATCH', '/api/settings', patch)
        expect(response.status, JSON.stringify(patch)).toBe(400)
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code)
      }
      expect(await server.json<Record<string, unknown>>('GET', '/api/settings')).toEqual({
        endpoint: null,
        model: null,
        permissionLevel: null,
      })
    })
  })

  test('a model API key never lands in settings, diagnostics or the database', async () => {
    const secret = 'sk-live-should-never-be-stored-0123456789'
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-settings-key-'))
    const dbPath = join(dir, 'h1bot.db')
    try {
      const server = await createTestServer({ entitlement: null, dbPath })
      try {
        await server.secrets.set(SECRET_KEYS.modelApiKey('deepseek'), secret)
        await server.json('PATCH', '/api/settings', {
          model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
          permissionLevel: 'workspace_write',
        })
        const settings = await server.json<unknown>('GET', '/api/settings')
        const diagnostics = await (await server.request('GET', '/api/diagnostics/export')).text()

        expect(JSON.stringify(settings)).not.toContain(secret)
        expect(diagnostics).not.toContain(secret)
        // The settings table stores JSON values only; a key must not be one.
        expect(readFileSync(dbPath, 'utf8')).not.toContain(secret)
      } finally {
        await server.close()
      }
    } finally {
      removeTemp(dir)
    }
  })
})
