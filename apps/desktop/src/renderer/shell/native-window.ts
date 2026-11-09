import type { DeepLinkKind } from '../../shell/deep-link'

/**
 * Renderer-side view of the sandboxed `window.h1bot` bridge the desktop shell
 * exposes. In a browser (Vite dev, tests, the website) there is no bridge and
 * every caller falls back to the in-window CSS animation — that is intentional,
 * not a degraded mode.
 */

export interface DeepLinkPayload {
  readonly kind: DeepLinkKind
  readonly code: string
  readonly state: string | null
}

export interface UpdateStatus {
  readonly state: 'checking' | 'available' | 'none' | 'downloaded' | 'error'
  readonly version?: string
  readonly detail?: string
}

type Unsubscribe = () => void

export interface NativeBridge {
  readonly window: {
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
