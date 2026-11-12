/**
 * Browser shim for the `node:crypto` imports in the frozen contracts barrel.
 *
 * The renderer has no Node built-ins — Vite externalises `node:crypto` and
 * throws on first access — so `vite.config.ts` aliases the specifier here.
 *
 * Only `randomUUID` is ever called in a browser: `InMemoryPairing` generates its
 * default pairing code with it. Web Crypto provides the same UUID; the fallback
 * only covers environments without it (the value is a mock-only code, never a
 * secret). The scoped-approval-token helpers (sha256/hmac) are server-side, so
 * their exports exist only to satisfy the bundler and fail loudly if a renderer
 * path ever reaches them.
 */
export function randomUUID(): string {
  const value = globalThis.crypto?.randomUUID?.()
  if (value !== undefined) return value
  return `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0').slice(-12)}`
}

function unavailable(name: string): never {
  throw new Error(
    `node:crypto.${name} is not available in the renderer; scoped approval tokens are minted and verified in the runtime server.`,
  )
}

export function createHash(): never {
  return unavailable('createHash')
}

export function createHmac(): never {
  return unavailable('createHmac')
}

export function timingSafeEqual(): never {
  return unavailable('timingSafeEqual')
}
