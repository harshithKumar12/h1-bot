/**
 * Billing presentation config.
 *
 * The payment provider and the currency are not decided in this repository
 * (see `docs/DECISIONS.md`). Nothing here is hardcoded: the currency comes from
 * `VITE_CURRENCY` at build time, and the checkout and portal URLs always come
 * from the control plane at runtime (`POST /billing/checkout-sessions` and
 * `POST /billing/portal-sessions`). When no currency is configured, prices
 * render as a neutral number and the page says the currency is confirmed at
 * checkout instead of inventing a symbol.
 */
const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env

/** ISO 4217 code, uppercase, or `''` when unset. */
export const CURRENCY = (env?.VITE_CURRENCY ?? '').trim().toUpperCase()

/** True when the build has no currency configured; pages show a neutral note. */
export const CURRENCY_UNSET = CURRENCY === ''
