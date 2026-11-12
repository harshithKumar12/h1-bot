import { InMemoryPairing, type PairingCode } from '@h1bot/contracts'

/** Real pairing state as the runtime reports it; never a timer. */
export type PairingState = 'unpaired' | 'paired' | 'offline' | 'revoked'

/**
 * `GET /api/pairing/status`. `paired` is true whenever a device credential is
 * stored, even when the control plane cannot be reached (`state: 'offline'`),
 * because the cached plan keeps the workspace usable.
 */
export interface PairingStatus {
  readonly state: PairingState
  readonly paired: boolean
  readonly accountId: string | null
  readonly credentialExpiresAt: number | null
  readonly error: { readonly code: string; readonly message: string } | null
}

/** A refused pairing code. The message is already safe to show to the user. */
export class PairingCodeError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'PairingCodeError'
    this.code = code
  }
}

/**
 * Everything the desktop needs from the pairing service.
 *
 * - `createCode` is the "show this code on screen" flow: the website mints the
 *   code and the app displays it while the browser approves it.
 * - `redeem` is the typed-code fallback: the app exchanges a code the website
 *   shows for a device credential. A device never mints codes itself.
 * - `check` re-validates a stored credential with the control plane at launch.
 */
export interface PairingClient {
  createCode: () => Promise<PairingCode>
  status: () => Promise<PairingStatus>
  redeem: (code: string) => Promise<PairingStatus>
  check: () => Promise<PairingStatus>
}

export interface MockPairingOptions {
  readonly now?: () => number
  readonly ttlMs?: number
  /** Code generator. Defaults to a browser-safe random id. */
  readonly generate?: () => string
  /** Start as an already-paired computer (relaunch and boot tests). */
  readonly paired?: boolean
}

/**
 * The contracts double defaults to `node:crypto`, which Vite externalises in the
 * renderer. Generate codes from Web Crypto instead so the mock also works in a
 * browser/Electron renderer, not only under Node.
 */
function randomCode(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid === undefined) return Math.random().toString(36).slice(2, 10).toUpperCase()
  return uuid.replace(/-/g, '').slice(0, 8).toUpperCase()
}

/** The control plane deliberately gives one message for wrong/expired/used. */
const INVALID_CODE_MESSAGE = 'This pairing code is not valid. Start pairing again.'

const MOCK_CREDENTIAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

/**
 * MOCK. Wraps the frozen `InMemoryPairing` double so the renderer can build the
 * device-authorization flow without a control plane. `live.ts` supplies the real
 * HTTP client; nothing else in the renderer imports `InMemoryPairing`.
 */
export function createMockPairingClient(options: MockPairingOptions = {}): PairingClient {
  const now = options.now ?? (() => Date.now())
  const pairing = new InMemoryPairing({
    now: options.now,
    ttlMs: options.ttlMs,
    generate: options.generate ?? randomCode,
  })
  let owned: PairingCode | null = null
  const used = new Set<string>()
  let paired = options.paired === true

  const status = (): PairingStatus => ({
    state: paired ? 'paired' : 'unpaired',
    paired,
    accountId: paired ? 'acct_preview' : null,
    credentialExpiresAt: paired ? now() + MOCK_CREDENTIAL_LIFETIME_MS : null,
    error: null,
  })

  return {
    createCode: async () => {
      owned = await pairing.create()
      return owned
    },
    status: async () => status(),
    redeem: async (code) => {
      const normalized = code.trim().toUpperCase()
      const mine = owned
      if (mine === null || normalized !== mine.code || used.has(normalized) || now() >= mine.expiresAt) {
        throw new PairingCodeError('pairing_code_invalid', INVALID_CODE_MESSAGE)
      }
      used.add(normalized)
      paired = true
      return status()
    },
    check: async () => status(),
  }
}
