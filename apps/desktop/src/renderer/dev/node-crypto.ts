/**
 * Dev-only `node:crypto` shim for the Vite server.
 *
 * The renderer runs in a browser context. `packages/contracts` re-exports its
 * mock doubles eagerly, and `mock-pairing.ts` imports `randomUUID` from
 * `node:crypto`, which Vite externalises and then throws on at module load.
 * The shim only exists so `?preview=` fixtures load in a plain browser; it is
 * never part of the packaged build.
 */
export function randomUUID(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid !== undefined) return uuid
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
}
