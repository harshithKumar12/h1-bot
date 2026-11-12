import { describe, expect, test } from 'bun:test'
import {
  ApiError,
  buildPath,
  createHttpApi,
  createMockApi,
} from '../src/api/client'
import { CONTRACT_OPERATIONS } from '../src/api/generated/operations'

const DAY_MS = 24 * 60 * 60 * 1000
const FIXED_NOW = Date.UTC(2026, 0, 1, 9, 0, 0)

function newMock() {
  return createMockApi({ now: () => FIXED_NOW })
}

async function signedIn() {
  const api = newMock()
  const session = await api.signup({ email: 'a@example.com', password: 'correct horse' })
  return { api, session }
}

async function mint(api: ReturnType<typeof newMock>): Promise<string> {
  const { code } = await api.createPairingCode()
  return code
}

describe('contract paths', () => {
  test('buildPath fills a path parameter and encodes it', () => {
    expect(buildPath('deleteDeviceByDeviceId', { deviceId: 'dev 1/2' })).toBe('/device/dev%201%2F2')
  })

  test('buildPath rejects a missing path parameter', () => {
    expect(() => buildPath('deleteDeviceByDeviceId')).toThrow(ApiError)
  })

  test('operations without parameters keep their literal path', () => {
    expect(buildPath('getDownloads')).toBe('/downloads')
    expect(buildPath('getEntitlement')).toBe('/entitlement')
  })

  test('the client only ever calls contract operations', () => {
    for (const [key, operation] of Object.entries(CONTRACT_OPERATIONS)) {
      const params = Object.fromEntries(operation.pathParams.map((name) => [name, 'id1']))
      expect(buildPath(key as keyof typeof CONTRACT_OPERATIONS, params).startsWith('/')).toBe(true)
    }
  })
})

describe('mock control plane: accounts', () => {
  test('signup returns a session for the new account', async () => {
    const { session } = await signedIn()
    expect(session.accountId.startsWith('acc_mock_')).toBe(true)
    expect(session.accessToken.startsWith('mock_access_')).toBe(true)
    expect(session.expiresAt).toBe(FIXED_NOW + DAY_MS)
  })

  test('signup rejects a duplicate email with a 409', async () => {
    const { api } = await signedIn()
    const failure = await api
      .signup({ email: 'A@Example.com', password: 'another password' })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(409)
    expect((failure as ApiError).code).toBe('account_exists')
  })

  test('signup validates the email and the password length', async () => {
    const api = newMock()
    await expect(api.signup({ email: 'nope', password: 'long enough' })).rejects.toThrow(
      'Enter a valid email address.',
    )
    await expect(api.signup({ email: 'a@example.com', password: 'short' })).rejects.toThrow(
      'Use at least 8 characters.',
    )
  })

  test('login accepts the right password and rejects the wrong one', async () => {
    const { api, session } = await signedIn()
    await expect(api.login({ email: 'a@example.com', password: 'nope' })).rejects.toThrow(
      'Email or password is not correct.',
    )
    const again = await api.login({ email: 'A@EXAMPLE.COM', password: 'correct horse' })
    expect(again.accountId).toBe(session.accountId)
  })

  test('login rejects an unknown email', async () => {
    const api = newMock()
    await expect(api.login({ email: 'nobody@example.com', password: 'whatever' })).rejects.toThrow(
      'Email or password is not correct.',
    )
  })

  test('logout clears the session, so account reads fail with 401', async () => {
    const { api } = await signedIn()
    await api.logout()
    const failure = await api.getEntitlement().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(401)
    await expect(api.listDevices()).rejects.toThrow('Sign in to continue.')
  })
})

describe('mock control plane: entitlement and downloads', () => {
  test('a new account is on a 10-day trial with the Free bot allowance', async () => {
    const { api } = await signedIn()
    const entitlement = await api.getEntitlement()
    expect(entitlement.plan).toBe('trial')
    expect(entitlement.status).toBe('trial')
    expect(entitlement.botLimit).toBe(2)
    expect(entitlement.botsUsed).toBe(0)
    expect(entitlement.periodEndsAt).toBeNull()
    expect(entitlement.trialEndsAt).toBe(FIXED_NOW + 10 * DAY_MS)
  })

  test('download links are empty until a release is published', async () => {
    const { api } = await signedIn()
    expect(await api.getDownloads()).toEqual({})
  })
})

describe('mock control plane: computers', () => {
  test('pairing needs a session', async () => {
    const api = newMock()
    await expect(api.createPairingCode()).rejects.toThrow('Sign in to continue.')
    await expect(api.pairDevice({ code: 'ABCD', deviceName: 'Laptop' })).rejects.toThrow(
      'Sign in to continue.',
    )
  })

  test('a code is minted, single-use and expiring', async () => {
    const { api } = await signedIn()
    const { code, expiresAt } = await api.createPairingCode()
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(expiresAt).toBe(FIXED_NOW + 10 * 60 * 1000)

    const device = await api.pairDevice({ code, deviceName: 'Studio', platform: 'macos' })
    expect(device.name).toBe('Studio')
    expect(device.platform).toBe('macos')
    expect(device.createdAt).toBe(FIXED_NOW)
    expect(await api.listDevices()).toHaveLength(1)

    const reused = await api.pairDevice({ code, deviceName: 'Other' }).catch((e: unknown) => e)
    expect((reused as ApiError).code).toBe('invalid_code')
  })

  test('an invented code is rejected instead of accepted by its shape', async () => {
    const { api } = await signedIn()
    const failure = await api
      .pairDevice({ code: 'ABCD-1234', deviceName: 'Studio' })
      .catch((error: unknown) => error)
    expect((failure as ApiError).status).toBe(400)
    expect((failure as ApiError).message).toContain('not valid or has expired')
  })

  test('an expired code is rejected', async () => {
    let now = FIXED_NOW
    const api = createMockApi({ now: () => now })
    await api.signup({ email: 'a@example.com', password: 'correct horse' })
    const { code } = await api.createPairingCode()
    now = FIXED_NOW + 10 * 60 * 1000
    const failure = await api.pairDevice({ code, deviceName: 'Studio' }).catch((e: unknown) => e)
    expect((failure as ApiError).code).toBe('invalid_code')
  })

  test('pairing the same computer again replaces it instead of failing', async () => {
    const { api } = await signedIn()
    const first = await api.pairDevice({ code: await mint(api), deviceName: 'Studio' })
    const second = await api.pairDevice({ code: await mint(api), deviceName: 'Studio' })
    expect(second.id).not.toBe(first.id)
    expect(await api.listDevices()).toHaveLength(1)
  })

  test('re-pairing works even when every computer slot is taken', async () => {
    const { api } = await signedIn()
    await api.pairDevice({ code: await mint(api), deviceName: 'One' })
    await api.pairDevice({ code: await mint(api), deviceName: 'Two' })
    await api.pairDevice({ code: await mint(api), deviceName: 'Three' })
    await api.pairDevice({ code: await mint(api), deviceName: 'Three' })
    expect(await api.listDevices()).toHaveLength(3)
  })

  test('pairing stops at the computer limit', async () => {
    const { api } = await signedIn()
    await api.pairDevice({ code: await mint(api), deviceName: 'One' })
    await api.pairDevice({ code: await mint(api), deviceName: 'Two' })
    await api.pairDevice({ code: await mint(api), deviceName: 'Three' })
    const failure = await api
      .pairDevice({ code: await mint(api), deviceName: 'Four' })
      .catch((error: unknown) => error)
    expect((failure as ApiError).code).toBe('device_limit')
    expect((failure as ApiError).message).toContain('maximum number of computers')
  })

  test('revoking removes the computer; an unknown id is a 404', async () => {
    const { api } = await signedIn()
    const device = await api.pairDevice({ code: await mint(api), deviceName: 'Studio' })
    await api.revokeDevice(device.id)
    expect(await api.listDevices()).toEqual([])

    const failure = await api.revokeDevice(device.id).catch((error: unknown) => error)
    expect((failure as ApiError).status).toBe(404)
  })
})

describe('mock control plane: profile', () => {
  test('the profile comes from the account and can be updated', async () => {
    const { api } = await signedIn()
    expect(await api.getProfile()).toEqual({ name: 'A', email: 'a@example.com' })

    const updated = await api.updateProfile({ name: 'Ada Lovelace' })
    expect(updated).toEqual({ name: 'Ada Lovelace', email: 'a@example.com' })
    expect(await api.getProfile()).toEqual({ name: 'Ada Lovelace', email: 'a@example.com' })
  })

  test('an invalid email or an empty name is rejected', async () => {
    const { api } = await signedIn()
    await expect(api.updateProfile({ email: 'nope' })).rejects.toThrow(
      'Enter a valid email address.',
    )
    await expect(api.updateProfile({ name: '   ' })).rejects.toThrow('Enter a name.')
  })

  test('the profile needs a session', async () => {
    await expect(newMock().getProfile()).rejects.toThrow('Sign in to continue.')
  })
})

describe('mock control plane: checkout', () => {
  test('checkout mints a hosted URL that expires in 30 minutes', async () => {
    const { api } = await signedIn()
    const checkout = await api.createCheckoutSession({ plan: 'monthly' })
    expect(checkout.url.startsWith('https://')).toBe(true)
    expect(checkout.url).toContain('/checkout/monthly-')
    expect(checkout.expiresAt).toBe(FIXED_NOW + 30 * 60 * 1000)
  })

  test('monthly and yearly get distinct sessions', async () => {
    const { api } = await signedIn()
    const monthly = await api.createCheckoutSession({ plan: 'monthly' })
    const yearly = await api.createCheckoutSession({ plan: 'yearly' })
    expect(yearly.url).not.toBe(monthly.url)
  })

  test('checkout needs a session', async () => {
    await expect(newMock().createCheckoutSession({ plan: 'monthly' })).rejects.toThrow(
      'Sign in to continue.',
    )
  })
})

describe('mock control plane: billing portal', () => {
  test('the portal mints a hosted URL for changing or cancelling the plan', async () => {
    const { api, session } = await signedIn()
    const portal = await api.createPortalSession()
    expect(portal.url.startsWith('https://')).toBe(true)
    expect(portal.url).toContain('/portal/')
    expect(portal.url).toContain(session.accountId)
    expect(portal.expiresAt).toBe(FIXED_NOW + 30 * 60 * 1000)
  })

  test('each portal session is distinct', async () => {
    const { api } = await signedIn()
    const first = await api.createPortalSession()
    const second = await api.createPortalSession()
    expect(second.url).not.toBe(first.url)
  })

  test('the portal needs a session', async () => {
    await expect(newMock().createPortalSession()).rejects.toThrow('Sign in to continue.')
  })
})

describe('http client', () => {
  test('sends the bearer token on authenticated calls', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const api = createHttpApi({
      baseUrl: 'https://api.example.com/',
      getToken: () => 'token-123',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init })
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch,
    })

    expect(await api.listDevices()).toEqual([])
    expect(calls[0]?.url).toBe('https://api.example.com/device')
    expect(calls[0]?.init?.method).toBe('GET')
    const headers = (calls[0]?.init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe('Bearer token-123')
  })

  test('refuses an authenticated call when there is no token', async () => {
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      getToken: () => null,
      fetchImpl: (async () => {
        throw new Error('should not be called')
      }) as unknown as typeof fetch,
    })
    await expect(api.getEntitlement()).rejects.toThrow('Sign in to continue.')
  })

  test('a 204 response resolves without parsing a body', async () => {
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      getToken: () => 'token',
      fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch,
    })
    expect(await api.logout()).toBeUndefined()
  })

  test('an error body becomes an ApiError with the contract code', async () => {
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ code: 'account_exists', message: 'Already registered.' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    })

    const failure = await api
      .signup({ email: 'a@example.com', password: 'password123' })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).code).toBe('account_exists')
    expect((failure as ApiError).status).toBe(409)
    expect((failure as ApiError).message).toBe('Already registered.')
  })

  test('a non-JSON error still produces a readable message', async () => {
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      fetchImpl: (async () => new Response('boom', { status: 502 })) as typeof fetch,
    })
    const failure = await api.getDownloads().catch((error: unknown) => error)
    expect((failure as ApiError).code).toBe('http_error')
    expect((failure as ApiError).message).toBe('Request failed (502).')
  })

  test('the device path parameter is encoded in the request URL', async () => {
    let requested = ''
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      getToken: () => 'token',
      fetchImpl: (async (url: string | URL | Request) => {
        requested = String(url)
        return new Response(null, { status: 204 })
      }) as typeof fetch,
    })
    await api.revokeDevice('dev/1')
    expect(requested).toBe('https://api.example.com/device/dev%2F1')
  })
})
