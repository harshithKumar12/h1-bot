/**
 * Browser-to-app authorization hand-off (K3, D11 hand-off half).
 *
 * The browser ends the flow at `h1bot://pair?code=…` (or the `/complete` form);
 * the OS launches or focuses the packaged app and passes the URL as an argv
 * entry (Windows/Linux) or through the `open-url` event (macOS). The desktop
 * never accepts a session token over a deep link: the only thing a deep link
 * may carry is the same single-use pairing code `POST /device/pair` redeems
 * (`PairRequest.code` in the frozen OpenAPI). Everything else is rejected.
 */

export const DEEP_LINK_SCHEME = 'h1bot'

export type DeepLinkKind = 'auth' | 'pair'

export interface DeepLinkPayload {
  readonly kind: DeepLinkKind
  readonly code: string
  /** Opaque round-trip value from the website; echoed to the renderer only. */
  readonly state: string | null
}

/** The frozen pairing-code generator alphabet is a subset of this. */
const CODE_PATTERN = /^[A-Z0-9]{4,64}$/
const STATE_PATTERN = /^[A-Za-z0-9._~-]{1,200}$/
const PATHS: Readonly<Record<DeepLinkKind, readonly string[]>> = {
  auth: ['', '/callback'],
  pair: ['', '/complete'],
}

/** The code shape the contract's pairing endpoints issue and accept. */
export function normalizePairingCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toUpperCase()
  return CODE_PATTERN.test(trimmed) ? trimmed : null
}

/**
 * Parses one `h1bot://` URL. Returns `null` for every other scheme, unknown
 * host, unknown path, missing/duplicated code or malformed state, so a hostile
 * link is indistinguishable from a typo.
 */
export function parseDeepLink(raw: string): DeepLinkPayload | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }

  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) return null
  if (url.username !== '' || url.password !== '' || url.port !== '') return null

  const kind = url.hostname.toLowerCase() as DeepLinkKind
  if (kind !== 'auth' && kind !== 'pair') return null
  if (!PATHS[kind].includes(url.pathname.replace(/\/+$/, ''))) return null

  const codes = url.searchParams.getAll('code')
  if (codes.length !== 1) return null
  const code = normalizePairingCode(codes[0])
  if (code === null) return null

  const states = url.searchParams.getAll('state')
  if (states.length > 1) return null
  const state = states[0] ?? null
  if (state !== null && !STATE_PATTERN.test(state)) return null

  return { kind, code, state }
}

export function buildDeepLink(kind: DeepLinkKind, code: string, state?: string): string {
  const normalized = normalizePairingCode(code)
  if (normalized === null) throw new Error('Invalid pairing code')
  const query = new URLSearchParams({ code: normalized })
  if (state !== undefined) query.set('state', state)
  return `${DEEP_LINK_SCHEME}://${kind}?${query.toString()}`
}

/**
 * Picks the first deep link out of a process argv. A second launch on Windows
 * arrives as `app.exe --some-switch h1bot://pair?code=…`; the presence of other
 * arguments or a file path must not stop the hand-off.
 */
export function findDeepLink(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (!arg.startsWith(`${DEEP_LINK_SCHEME}://`)) continue
    if (parseDeepLink(arg) !== null) return arg
  }
  return null
}

/**
 * The `PairRequest` body the desktop would post to `POST /device/pair` once the
 * browser has handed the code back. Shape only; the request itself is S7's.
 */
export interface PairRequestShape {
  readonly code: string
  readonly deviceName: string
  readonly platform: string
}

export function toPairRequest(
  payload: DeepLinkPayload,
  device: { readonly deviceName: string; readonly platform: string },
): PairRequestShape | null {
  if (payload.kind !== 'pair') return null
  const code = normalizePairingCode(payload.code)
  const deviceName = device.deviceName.trim()
  if (code === null || deviceName === '') return null
  return { code, deviceName, platform: device.platform.trim() || 'unknown' }
}
