/**
 * Caller address for per-IP rate limits.
 *
 * `X-Forwarded-For` is client-controlled, so it is only trusted when the
 * deployment declares how many proxies sit in front of the API
 * (`H1BOT_TRUSTED_PROXY_HOPS`). With zero hops the socket peer address is the
 * only source, so a direct caller cannot pick its own bucket.
 *
 * Each trusted proxy appends the address it saw to the right of the chain
 * (`$proxy_add_x_forwarded_for`), so with `hops = N` the real caller is the
 * N-th entry counted from the right; anything to its left is unverified and
 * ignored.
 */
export interface ClientAddressInput {
  /** Raw `X-Forwarded-For` header, or null when absent. */
  readonly forwardedFor: string | null
  /** Address of the TCP peer (the closest proxy, or the caller itself). */
  readonly peerAddress: string | null
  /** Number of proxies this deployment trusts. Zero disables header parsing. */
  readonly trustedProxyHops: number
}

function clean(value: string | null): string | null {
  if (value === null) return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export function resolveClientIp(input: ClientAddressInput): string | null {
  const peer = clean(input.peerAddress)
  const hops = Number.isSafeInteger(input.trustedProxyHops) && input.trustedProxyHops > 0 ? input.trustedProxyHops : 0
  if (hops === 0) return peer

  const chain = (input.forwardedFor ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')

  // Index from the right: the last `hops - 1` entries are our own proxies and
  // the entry before them is the caller. Shorter chains are unusable, so the
  // socket peer wins instead of a value the caller could have invented.
  const index = chain.length - hops
  if (index < 0 || index >= chain.length) return peer
  return clean(chain[index] ?? null) ?? peer
}
