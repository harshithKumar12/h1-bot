import { InMemoryPairing, type PairingCode } from '@h1bot/contracts'

/**
 * The one control-plane call the desktop needs before it is paired:
 * `POST /devices/pairing-codes`, authenticated, returning a single-use code
 * and the moment it stops being redeemable.
 */
export interface PairingClient {
  createCode: () => Promise<PairingCode>
}

export interface MockPairingOptions {
  readonly now?: () => number
  readonly ttlMs?: number
  /** Code generator. Defaults to a browser-safe random id. */
  readonly generate?: () => string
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

/**
 * MOCK. Wraps the frozen `InMemoryPairing` double so the renderer can build the
 * device-authorization flow before `apps/api` exists. S7 replaces this with the
 * real HTTP client; nothing else in the renderer imports `InMemoryPairing`.
 */
export function createMockPairingClient(options: MockPairingOptions = {}): PairingClient {
  const pairing = new InMemoryPairing({
    now: options.now,
    ttlMs: options.ttlMs,
    generate: options.generate ?? randomCode,
  })
  return {
    createCode: () => pairing.create(),
  }
}
