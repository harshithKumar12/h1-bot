/**
 * Browser shim for the single `node:crypto` import in the frozen contracts
 * barrel (`InMemoryPairing` generates its default code with `randomUUID`).
 *
 * The renderer has no Node built-ins — Vite externalises `node:crypto` and
 * throws on first access — so `vite.config.ts` aliases the specifier here. Web
 * Crypto provides the same UUID; the fallback only covers environments without
 * it (the value is a mock-only code, never a secret).
 */
export function randomUUID(): string {
  const value = globalThis.crypto?.randomUUID?.()
  if (value !== undefined) return value
  return `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0').slice(-12)}`
}
