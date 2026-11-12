import type { Entitlement, PairingCode } from '@h1bot/contracts'

/**
 * Minimal client for the control plane (apps/api). The desktop talks to it only
 * for account, entitlement and device pairing; task execution never leaves the
 * machine.
 *
 * The bearer credential (a device token after pairing, or `null` while the app
 * is redeeming a one-time code) is held in memory and used in one header. It is
 * never logged, placed in a URL, returned to the renderer or included in an
 * error message.
 */
export interface ControlPlaneAccount {
  readonly email: string
  readonly name: string
}

export interface ControlPlanePairInput {
  readonly code: string
  readonly deviceName: string
  readonly platform?: string
}

/**
 * `POST /device/pair` response. `credential` is an additive field requested in
 * `docs/CONTRACT-REQUESTS.md`; it is the only secret this client ever receives.
 */
export interface ControlPlanePairedDevice {
  readonly id: string
  readonly name: string
  readonly credential: string
  readonly credentialExpiresAt: number
}

export interface ControlPlaneOptions {
  readonly baseUrl: string
  /** Device credential, or `null` for the unauthenticated code exchange. */
  readonly token: string | null
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
}

export class ControlPlaneError extends Error {
  readonly code: string
  readonly status: number | null
  readonly retryable: boolean

  constructor(code: string, message: string, options: { status?: number | null; retryable?: boolean } = {}) {
    super(message)
    this.name = 'ControlPlaneError'
    this.code = code
    this.status = options.status ?? null
    this.retryable = options.retryable ?? false
  }
}

function isEntitlement(value: unknown): value is Entitlement {
  if (value === null || typeof value !== 'object') return false
  const record = value as Partial<Entitlement>
  return (
    typeof record.accountId === 'string' &&
    (record.plan === 'trial' || record.plan === 'free' || record.plan === 'monthly' || record.plan === 'yearly') &&
    (record.status === 'trial' ||
      record.status === 'active' ||
      record.status === 'expired' ||
      record.status === 'cancelled') &&
    Number.isInteger(record.botLimit) &&
    Number.isInteger(record.botsUsed) &&
    Number.isInteger(record.deviceLimit) &&
    Number.isFinite(record.updatedAt) &&
    record.features !== null &&
    typeof record.features === 'object'
  )
}

export class ControlPlaneClient {
  private readonly baseUrl: string
  private readonly token: string | null
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: ControlPlaneOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '')
    this.token = options.token
    this.timeoutMs = options.timeoutMs ?? 5_000
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  async getEntitlement(): Promise<Entitlement> {
    const body = await this.request('GET', '/entitlement')
    if (!isEntitlement(body)) {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid plan response.')
    }
    return body
  }

  async getAccount(): Promise<ControlPlaneAccount> {
    const body = await this.request('GET', '/account')
    if (body === null || typeof body !== 'object') {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid account response.')
    }
    const record = body as { email?: unknown; name?: unknown }
    if (typeof record.email !== 'string' || typeof record.name !== 'string') {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid account response.')
    }
    return { email: record.email, name: record.name }
  }

  /** Number of paired devices, for the account panel. Missing data is not fatal. */
  async countDevices(): Promise<number> {
    const body = await this.request('GET', '/device')
    return Array.isArray(body) ? body.length : 0
  }

  /** `POST /devices/pairing-codes`; only a signed-in browser session may mint. */
  async createPairingCode(): Promise<PairingCode> {
    const body = await this.request('POST', '/devices/pairing-codes', {})
    if (body === null || typeof body !== 'object') {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid pairing code.')
    }
    const record = body as { code?: unknown; expiresAt?: unknown }
    if (typeof record.code !== 'string' || !Number.isFinite(record.expiresAt)) {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid pairing code.')
    }
    return { code: record.code, expiresAt: record.expiresAt as number }
  }

  /**
   * `POST /device/pair` — redeems a one-time code and receives this computer's
   * own credential. Called with `token: null`: the code is the proof.
   */
  async pairDevice(input: ControlPlanePairInput): Promise<ControlPlanePairedDevice> {
    const body = await this.request('POST', '/device/pair', input)
    if (body === null || typeof body !== 'object') {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid pairing response.')
    }
    const record = body as {
      id?: unknown
      name?: unknown
      credential?: unknown
      credentialExpiresAt?: unknown
    }
    if (
      typeof record.id !== 'string' ||
      typeof record.name !== 'string' ||
      typeof record.credential !== 'string' ||
      record.credential.length < 20 ||
      !Number.isFinite(record.credentialExpiresAt)
    ) {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an invalid pairing response.')
    }
    return {
      id: record.id,
      name: record.name,
      credential: record.credential,
      credentialExpiresAt: record.credentialExpiresAt as number,
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort('timeout'), this.timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          ...(this.token === null ? {} : { authorization: `Bearer ${this.token}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) {
      const aborted = (error as Error)?.name === 'AbortError'
      throw new ControlPlaneError(
        aborted ? 'control_plane_timeout' : 'control_plane_unreachable',
        aborted
          ? 'The account service did not answer in time.'
          : 'The account service could not be reached.',
        { retryable: true },
      )
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 401) {
      throw new ControlPlaneError('control_plane_unauthorized', 'This computer is no longer authorized.', {
        status: 401,
      })
    }
    if (!response.ok) {
      let code = `control_plane_${response.status}`
      // The server's own sentence is what the user needs (a wrong, expired or
      // reused pairing code all say the same thing and name the cause), so it
      // travels with the error instead of being replaced by a generic line.
      let message = 'The account service refused that request.'
      // `ApiError` in the frozen contract is flat (`{ code, message }`); older
      // servers and the test fake nested it under `error`. Accept both so a
      // refusal keeps its stable code instead of degrading to a status string.
      try {
        const payload = (await response.json()) as {
          code?: unknown
          message?: unknown
          error?: { code?: unknown; message?: unknown }
        }
        if (typeof payload.code === 'string') code = payload.code
        else if (typeof payload.error?.code === 'string') code = payload.error.code
        const said = typeof payload.message === 'string' ? payload.message : payload.error?.message
        if (typeof said === 'string' && said.trim() !== '' && said.length <= 300) message = said.trim()
      } catch {
        // Non-JSON error body; keep the status-derived code and generic message.
      }
      throw new ControlPlaneError(code, message, {
        status: response.status,
        retryable: response.status >= 500 || response.status === 429,
      })
    }
    if (response.status === 204) return null
    try {
      return (await response.json()) as unknown
    } catch {
      throw new ControlPlaneError('invalid_control_plane_response', 'The server sent an unreadable response.')
    }
  }
}
