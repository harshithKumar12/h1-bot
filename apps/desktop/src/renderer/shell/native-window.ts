import type { DeepLinkKind } from '../../shell/deep-link'

/**
 * Renderer-side view of the sandboxed `window.h1bot` bridge the desktop shell
 * exposes. In a browser (Vite dev, tests, the website) there is no bridge and
 * every caller falls back to the in-window CSS animation — that is intentional,
 * not a degraded mode.
 */

/** Outcome of the shell redeeming a `h1bot://pair` code with the runtime. */
export interface DeepLinkPairingResult {
  readonly ok: boolean
  readonly state: string
  readonly code?: string
  readonly message?: string
}

export interface DeepLinkPayload {
  readonly kind: DeepLinkKind
  readonly code: string
  readonly state: string | null
  /** Present for `pair` links once the shell has tried to redeem the code. */
  readonly pairing?: DeepLinkPairingResult
}

/** The shell's view of the local runtime server across a crash/restart. */
export type LocalServerState = 'starting' | 'ready' | 'restarting' | 'failed'

export interface LocalServerStatus {
  readonly state: LocalServerState
}

export interface LocalServerRestartResult {
  readonly ok: boolean
  readonly message?: string
}

export interface UpdateStatus {
  readonly state: 'checking' | 'available' | 'none' | 'downloaded' | 'error'
  readonly version?: string
  readonly detail?: string
}

type Unsubscribe = () => void

export interface NativeBridge {
  /**
   * Set by a shell that draws the OS caption buttons itself (Windows
   * `titleBarOverlay`). The preload exposes the object form
   * (`{ overlay, inset, height }`); a bare boolean is kept for older shells.
   * Missing means false: the renderer must draw its own plain glyph buttons so
   * the window can still be closed.
   */
  readonly nativeWindowControls?:
    | boolean
    | { readonly overlay?: boolean; readonly inset?: boolean; readonly height?: number }
  readonly window: {
    readonly nativeWindowControls?: boolean
    reveal(): void
    dismiss(): void
    confirmClose(): void
    minimize(): void
    toggleMaximize(): void
    onCloseRequested(listener: () => void): Unsubscribe
    onMaximized(listener: (maximized: boolean) => void): Unsubscribe
  }
  readonly motion: {
    reduced(): Promise<boolean>
  }
  readonly deepLink: {
    onOpen(listener: (payload: DeepLinkPayload) => void): Unsubscribe
  }
  readonly updates?: {
    status(listener: (status: UpdateStatus) => void): Unsubscribe
    check(): Promise<{ state: string }>
    install(): void
  }
  /**
   * The local server handle, read live: after a crash the supervisor starts a
   * replacement on a new port, and the renderer must not keep the dead one.
   */
  readonly localServer?: {
    get(): unknown
    status(listener: (status: LocalServerStatus) => void): Unsubscribe
    restart(): Promise<LocalServerRestartResult>
  }
  readonly diagnostics?: {
    export(): Promise<{ saved: boolean; path?: string; error?: string }>
  }
  /**
   * Startup reporting: a packaged build that cannot reach the local server
   * hands control back to the shell's error page instead of showing samples.
   */
  readonly startup?: {
    log(): Promise<string>
    relaunch(): void
    failed(message: string): void
  }
}

const isFunction = (value: unknown): value is (...args: never[]) => unknown => typeof value === 'function'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** A partial or hostile `window.h1bot` is treated as absent, not trusted. */
export function getNativeBridge(scope: unknown = globalThis): NativeBridge | null {
  if (!isObject(scope)) return null
  const bridge = (scope as { h1bot?: unknown }).h1bot
  if (!isObject(bridge)) return null
  const windowApi = bridge.window
  const motion = bridge.motion
  const deepLink = bridge.deepLink
  if (!isObject(windowApi) || !isObject(motion) || !isObject(deepLink)) return null

  const methods = ['reveal', 'dismiss', 'confirmClose', 'minimize', 'toggleMaximize', 'onCloseRequested', 'onMaximized']
  if (!methods.every((name) => isFunction(windowApi[name]))) return null
  if (!isFunction(motion.reduced) || !isFunction(deepLink.onOpen)) return null

  return bridge as unknown as NativeBridge
}

/**
 * The shell owns the title bar. When it reports native caption buttons the
 * renderer draws none and reserves their space; when the flag is missing it is
 * treated as false (hard requirement 2).
 *
 * The preload reports `{ overlay, inset, height }`; both of the OS-drawn cases
 * mean "do not draw our own buttons". A bare boolean stays supported.
 */
export function readNativeWindowControls(bridge: NativeBridge | null): boolean {
  if (bridge === null) return false
  const flag = bridge.nativeWindowControls
  if (flag === true) return true
  if (typeof flag === 'object' && flag !== null) {
    return flag.overlay === true || flag.inset === true
  }
  return bridge.window.nativeWindowControls === true
}

export interface AppInfo {
  readonly version: string
  readonly channel: string
}

/** Version and release channel for Settings → About, the only place a channel shows. */
export async function readAppInfo(scope: unknown = globalThis): Promise<AppInfo | null> {
  if (!isObject(scope)) return null
  const api = (scope as { h1bot?: unknown }).h1bot
  if (!isObject(api) || !isFunction(api.version)) return null
  try {
    const value = await (api.version as () => Promise<unknown>)()
    if (!isObject(value)) return null
    const version = value.version
    const channel = value.channel
    if (typeof version !== 'string' || typeof channel !== 'string') return null
    return { version, channel }
  } catch {
    return null
  }
}
