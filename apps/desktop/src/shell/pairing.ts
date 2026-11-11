import type { DeepLinkPayload } from './deep-link.js'
import type { ServerTarget } from './runtime-server.js'

/**
 * Redeems a `h1bot://pair?code=…` hand-off from the shell's main process.
 *
 * The website never redeems: the OS launches the app with the code, and this
 * function posts it to the app's own loopback runtime, which calls the control
 * plane and stores the returned device credential in the OS credential store.
 *
 * Nothing here reads the credential back. Only a small, secret-free result
 * object crosses to the renderer.
 */
export interface PairingResult {
  readonly ok: boolean
  readonly state: 'paired' | 'offline' | 'revoked' | 'unpaired' | 'unreachable'
  readonly code: string | null
  readonly message: string | null
}

export interface PairingRedeemOptions {
  readonly target: ServerTarget
  readonly payload: DeepLinkPayload
  readonly deviceName: string
  readonly platform: 'windows' | 'macos' | 'linux'
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

interface PairingStatusBody {
  readonly state?: unknown
  readonly error?: { readonly code?: unknown; readonly message?: unknown } | null
}

const STATES = new Set(['paired', 'offline', 'revoked', 'unpaired'])

function readState(body: unknown): PairingResult['state'] {
  if (typeof body !== 'object' || body === null) return 'unreachable'
  const status = body as PairingStatusBody
  return typeof status.state === 'string' && STATES.has(status.state)
    ? (status.state as PairingResult['state'])
    : 'unreachable'
}

function readError(body: unknown): { code: string; message: string } | null {
  if (typeof body !== 'object' || body === null) return null
  const error = (body as { error?: unknown }).error
  if (typeof error !== 'object' || error === null) return null
  const record = error as { code?: unknown; message?: unknown }
  return {
    code: typeof record.code === 'string' ? record.code : 'pairing_failed',
    message: typeof record.message === 'string' ? record.message : 'Pairing could not be completed.',
  }
}

export async function redeemPairingCode(options: PairingRedeemOptions): Promise<PairingResult> {
  if (options.payload.kind !== 'pair') {
    return { ok: false, state: 'unpaired', code: 'not_a_pair_link', message: null }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort('timeout'), options.timeoutMs ?? 20_000)

  let response: Response
  try {
    response = await fetchImpl(`${options.target.url}/api/pairing/redeem`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        // The per-launch token authorizes this loopback API only.
        authorization: `Bearer ${options.target.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        code: options.payload.code,
        deviceName: options.deviceName,
        platform: options.platform,
      }),
    })
  } catch {
    return {
      ok: false,
      state: 'unreachable',
      code: 'local_server_unreachable',
      message: 'The app could not finish pairing. Try again from the website.',
    }
  } finally {
    clearTimeout(timer)
  }

  let body: unknown = null
  try {
    body = (await response.json()) as unknown
  } catch {
    body = null
  }

  if (!response.ok) {
    const error = readError(body)
    return {
      ok: false,
      state: 'unpaired',
      code: error?.code ?? `pairing_http_${response.status}`,
      message: error?.message ?? 'That pairing code is not valid. Start pairing again.',
    }
  }

  const state = readState(body)
  return {
    ok: state === 'paired' || state === 'offline',
    state,
    code: null,
    message: null,
  }
}
