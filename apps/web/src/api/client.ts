import { CONTRACT_OPERATIONS, type ContractOperationKey } from './generated/operations'
import type {
  AccountProfile,
  AccountProfileUpdate,
  AuthSession,
  CheckoutRequest,
  CheckoutSession,
  Device,
  Downloads,
  Entitlement,
  LoginRequest,
  PairRequest,
  PairingCode,
  PortalSession,
  SignupRequest,
} from './generated/types'
import { TRIAL_DAYS } from '../content/plans.generated'

/**
 * The website is a client of the frozen control-plane contract
 * (`packages/contracts/openapi/api.yaml`). Paths come from the generated
 * operations table so this file cannot drift from the contract.
 *
 * It contains no task, bot or execution call of any kind: the public site never
 * runs agents. Bot creation and task execution live in the desktop app.
 */

export type ApiClientKind = 'http' | 'mock'

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export interface WebApi {
  readonly kind: ApiClientKind
  signup(body: SignupRequest): Promise<AuthSession>
  login(body: LoginRequest): Promise<AuthSession>
  logout(): Promise<void>
  getProfile(): Promise<AccountProfile>
  updateProfile(body: AccountProfileUpdate): Promise<AccountProfile>
  listDevices(): Promise<Device[]>
  createPairingCode(): Promise<PairingCode>
  pairDevice(body: PairRequest): Promise<Device>
  revokeDevice(deviceId: string): Promise<void>
  getEntitlement(): Promise<Entitlement>
  createCheckoutSession(body: CheckoutRequest): Promise<CheckoutSession>
  /** Opens the provider's hosted page for changing plan or cancelling. */
  createPortalSession(): Promise<PortalSession>
  getDownloads(): Promise<Downloads>
}

/** Builds a contract path, filling `{param}` segments and rejecting unknown keys. */
export function buildPath(
  key: ContractOperationKey,
  params: Readonly<Record<string, string>> = {},
): string {
  const operation = CONTRACT_OPERATIONS[key]
  let path: string = operation.path
  for (const name of operation.pathParams) {
    const value = params[name]
    if (value === undefined || value === '') {
      throw new ApiError('bad_request', `Missing path parameter: ${name}`)
    }
    path = path.replace(`{${name}}`, encodeURIComponent(value))
  }
  return path
}

export interface HttpApiOptions {
  readonly baseUrl: string
  readonly getToken?: () => string | null
  readonly fetchImpl?: typeof fetch
}

export function createHttpApi(options: HttpApiOptions): WebApi {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const base = options.baseUrl.replace(/\/$/, '')

  async function request<T>(
    key: ContractOperationKey,
    init: { body?: unknown; params?: Readonly<Record<string, string>> } = {},
  ): Promise<T> {
    const operation = CONTRACT_OPERATIONS[key]
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (operation.auth) {
      const token = options.getToken?.() ?? null
      if (!token) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
      headers.Authorization = `Bearer ${token}`
    }

    const response = await doFetch(`${base}${buildPath(key, init.params)}`, {
      method: operation.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })

    if (!response.ok) {
      const payload = await readError(response)
      throw new ApiError(payload.code, payload.message, response.status)
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  return {
    kind: 'http',
    signup: (body) => request<AuthSession>('postAccountSignup', { body }),
    login: (body) => request<AuthSession>('postAccountLogin', { body }),
    logout: () => request<void>('postLogout'),
    getProfile: () => request<AccountProfile>('getAccount'),
    updateProfile: (body) => request<AccountProfile>('patchAccount', { body }),
    listDevices: () => request<Device[]>('getDevice'),
    createPairingCode: () => request<PairingCode>('postDevicesPairingCodes'),
    pairDevice: (body) => request<Device>('postDevicePair', { body }),
    revokeDevice: (deviceId) =>
      request<void>('deleteDeviceByDeviceId', { params: { deviceId } }),
    getEntitlement: () => request<Entitlement>('getEntitlement'),
    createCheckoutSession: (body) =>
      request<CheckoutSession>('postBillingCheckoutSessions', { body }),
    createPortalSession: () => request<PortalSession>('postBillingPortalSessions'),
    getDownloads: () => request<Downloads>('getDownloads'),
  }
}

/** The platform's network function, named once so other modules can type it. */
export type FetchLike = typeof globalThis.fetch

export interface JsonRequestInit {
  readonly method: string
  readonly body?: unknown
  /** Send the stored bearer token; defaults to true. */
  readonly auth?: boolean
  /** Value for the relay's CSRF header. */
  readonly csrf?: string
  /** Query parameters, already decoded. */
  readonly search?: Readonly<Record<string, string>>
}

/**
 * JSON transport for endpoints that are additive to the generated contract.
 * Network access stays in this module so the website has exactly one place that
 * talks to the API.
 */
export function createJsonRequester(options: HttpApiOptions) {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const base = options.baseUrl.replace(/\/$/, '')

  return async function requestJson<T>(path: string, init: JsonRequestInit): Promise<T> {
    const query =
      init.search === undefined
        ? ''
        : `?${new URLSearchParams(init.search).toString()}`
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (init.csrf !== undefined) headers['x-h1bot-csrf'] = init.csrf
    if (init.auth !== false) {
      const token = options.getToken?.() ?? null
      if (!token) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
      headers.Authorization = `Bearer ${token}`
    }

    const response = await doFetch(`${base}${path}${query}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })

    if (!response.ok) {
      const payload = await readError(response)
      throw new ApiError(payload.code, payload.message, response.status)
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }
}

async function readError(response: Response): Promise<{ code: string; message: string }> {
  try {
    const parsed: unknown = await response.json()
    if (typeof parsed === 'object' && parsed !== null) {
      const candidate = parsed as Record<string, unknown>
      if (typeof candidate.code === 'string' && typeof candidate.message === 'string') {
        return { code: candidate.code, message: candidate.message }
      }
    }
  } catch {
    // fall through to the generic message
  }
  return { code: 'http_error', message: `Request failed (${response.status}).` }
}

const DAY_MS = 24 * 60 * 60 * 1000
const PAIRING_TTL_MS = 10 * 60 * 1000
const CHECKOUT_TTL_MS = 30 * 60 * 1000

export interface MockApiOptions {
  readonly now?: () => number
}

interface MockAccount {
  name: string
  email: string
  password: string
  createdAt: number
}

/**
 * Local stand-in for apps/api (S2). It implements the same `WebApi` interface and
 * only ever touches accounts, devices, entitlements, checkout links and download
 * links. Used until `VITE_API_BASE_URL` points at a running control plane.
 *
 * Pairing codes are minted, single-use and expiring here too, so the page cannot
 * pass by accepting any string that looks long enough.
 */
export function createMockApi(options: MockApiOptions = {}): WebApi {
  const now = options.now ?? (() => Date.now())
  const accounts = new Map<string, MockAccount>()
  const devices = new Map<string, Device[]>()
  const pairingCodes = new Map<string, { accountId: string; expiresAt: number }>()

  let session: AuthSession | null = null
  let nextId = 1
  let nextCheckout = 1

  function requireAccount(): { accountId: string; account: MockAccount } {
    if (!session) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
    const account = accounts.get(session.accountId)
    if (!account) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
    return { accountId: session.accountId, account }
  }

  function createSession(email: string, name: string): AuthSession {
    const id = `acc_mock_${nextId++}`
    accounts.set(id, { name, email, password: '', createdAt: now() })
    const created: AuthSession = {
      accountId: id,
      accessToken: `mock_access_${id}`,
      refreshToken: `mock_refresh_${id}`,
      expiresAt: now() + DAY_MS,
    }
    session = created
    devices.set(id, [])
    return created
  }

  return {
    kind: 'mock',

    async signup(body) {
      const email = body.email.trim().toLowerCase()
      if (!isEmail(email)) throw new ApiError('invalid_email', 'Enter a valid email address.', 400)
      if (body.password.length < 8) {
        throw new ApiError('weak_password', 'Use at least 8 characters.', 400)
      }
      for (const account of accounts.values()) {
        if (account.email === email) {
          throw new ApiError('account_exists', 'An account with this email already exists.', 409)
        }
      }
      const created = createSession(email, nameFromEmail(email))
      const account = accounts.get(created.accountId)
      if (account) account.password = body.password
      return created
    },

    async login(body) {
      const email = body.email.trim().toLowerCase()
      for (const [id, account] of accounts) {
        if (account.email === email) {
          if (account.password !== body.password) {
            throw new ApiError('invalid_credentials', 'Email or password is not correct.', 401)
          }
          const created: AuthSession = {
            accountId: id,
            accessToken: `mock_access_${id}`,
            refreshToken: `mock_refresh_${id}`,
            expiresAt: now() + DAY_MS,
          }
          session = created
          return created
        }
      }
      throw new ApiError('invalid_credentials', 'Email or password is not correct.', 401)
    },

    async logout() {
      session = null
    },

    async getProfile() {
      const { account } = requireAccount()
      return { name: account.name, email: account.email }
    },

    async updateProfile(body) {
      const { account } = requireAccount()
      const name = body.name === undefined ? undefined : body.name.trim()
      const email = body.email === undefined ? undefined : body.email.trim().toLowerCase()
      if (name !== undefined && name === '') {
        throw new ApiError('invalid_name', 'Enter a name.', 400)
      }
      if (email !== undefined && !isEmail(email)) {
        throw new ApiError('invalid_email', 'Enter a valid email address.', 400)
      }
      if (email !== undefined && email !== account.email) {
        for (const other of accounts.values()) {
          if (other.email === email) {
            throw new ApiError('account_exists', 'An account with this email already exists.', 409)
          }
        }
      }
      if (name !== undefined) account.name = name
      if (email !== undefined) account.email = email
      return { name: account.name, email: account.email }
    },

    async createPairingCode() {
      const { accountId } = requireAccount()
      let code = mintPairingCode()
      while (pairingCodes.has(code)) code = mintPairingCode()
      const expiresAt = now() + PAIRING_TTL_MS
      pairingCodes.set(code, { accountId, expiresAt })
      return { code, expiresAt }
    },

    async listDevices() {
      const { accountId } = requireAccount()
      return [...(devices.get(accountId) ?? [])]
    },

    async pairDevice(body) {
      const { accountId } = requireAccount()
      const code = body.code.trim().toUpperCase()
      const pending = pairingCodes.get(code)
      if (!pending || pending.accountId !== accountId || now() >= pending.expiresAt) {
        throw new ApiError(
          'invalid_code',
          'That pairing code is not valid or has expired.',
          400,
        )
      }
      pairingCodes.delete(code)
      const current = devices.get(accountId) ?? []
      // Re-pairing the same computer replaces its row instead of failing, and a
      // replacement does not use a second slot.
      const replaced = current.filter((device) => device.name !== body.deviceName)
      if (replaced.length >= 3) {
        throw new ApiError(
          'device_limit',
          'This account already has the maximum number of computers.',
          409,
        )
      }
      const device: Device = {
        id: `dev_mock_${nextId++}`,
        name: body.deviceName,
        ...(body.platform ? { platform: body.platform } : {}),
        createdAt: now(),
        lastSeenAt: now(),
      }
      devices.set(accountId, [...replaced, device])
      return device
    },

    async revokeDevice(deviceId) {
      const { accountId } = requireAccount()
      const list = devices.get(accountId) ?? []
      if (!list.some((device) => device.id === deviceId)) {
        throw new ApiError('not_found', 'That computer is not paired with this account.', 404)
      }
      devices.set(
        accountId,
        list.filter((device) => device.id !== deviceId),
      )
    },

    async getEntitlement() {
      const { accountId, account } = requireAccount()
      return {
        accountId,
        plan: 'trial',
        status: 'trial',
        botLimit: 2,
        botsUsed: 0,
        deviceLimit: 3,
        trialEndsAt: account.createdAt + TRIAL_DAYS * DAY_MS,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
        updatedAt: now(),
      }
    },

    async createCheckoutSession(body) {
      requireAccount()
      if (body.plan !== 'monthly' && body.plan !== 'yearly') {
        throw new ApiError('bad_request', 'Choose the monthly or the yearly plan.', 400)
      }
      // The stand-in mints a place to send the browser; it never charges anyone.
      return {
        url: `https://billing.h1bot.local/checkout/${body.plan}-${nextCheckout++}`,
        expiresAt: now() + CHECKOUT_TTL_MS,
      }
    },

    async createPortalSession() {
      const { accountId } = requireAccount()
      // The portal is where a plan is changed or cancelled. Same stand-in rule:
      // the URL is minted, nothing is charged or changed here.
      return {
        url: `https://billing.h1bot.local/portal/${accountId}-${nextCheckout++}`,
        expiresAt: now() + CHECKOUT_TTL_MS,
      }
    },

    async getDownloads() {
      // S9 publishes the installers. Until a release URL exists the site says so
      // instead of linking a file that is not there.
      return {}
    },
  }
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? ''
  if (local === '') return 'You'
  return local.charAt(0).toUpperCase() + local.slice(1)
}

/** Unambiguous 8-character code, grouped as XXXX-XXXX. */
function mintPairingCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let index = 0; index < 8; index += 1) {
    if (index === 4) code += '-'
    code += alphabet.charAt(Math.floor(Math.random() * alphabet.length))
  }
  return code
}
