import {
  getNativeBridge,
  type LocalServerRestartResult,
  type LocalServerState,
  type LocalServerStatus,
} from './shell/native-window'

/**
 * Renderer side of the shell's local-server supervisor (S10 D1).
 *
 * The sidecar is a child process and can be killed on its own while the window
 * lives. The shell then restarts it on a new loopback port; these helpers keep
 * the renderer from talking to the dead one and let the blocking screen ask for
 * a fresh start. Without a shell (browser dev, tests) every call is a no-op and
 * the caller falls back to a plain page reload.
 */

const STATES: ReadonlySet<string> = new Set(['starting', 'ready', 'restarting', 'failed'])

export function isLocalServerState(value: unknown): value is LocalServerState {
  return typeof value === 'string' && STATES.has(value)
}

function statusOf(value: unknown): LocalServerStatus | null {
  if (typeof value !== 'object' || value === null) return null
  const state = (value as { state?: unknown }).state
  return isLocalServerState(state) ? { state } : null
}

/** Subscribe to the supervisor's status. Returns a no-op without a shell. */
export function subscribeLocalServerStatus(listener: (status: LocalServerStatus) => void): () => void {
  const api = getNativeBridge()?.localServer
  if (api === undefined || typeof api.status !== 'function') return () => undefined
  try {
    return api.status((status) => {
      const parsed = statusOf(status)
      if (parsed !== null) listener(parsed)
    })
  } catch {
    return () => undefined
  }
}

/**
 * Ask the shell to stop and start the sidecar (the Retry action). A browser
 * cannot do this; the caller reloads the page instead.
 */
export async function restartLocalServer(): Promise<LocalServerRestartResult> {
  const api = getNativeBridge()?.localServer
  if (api === undefined || typeof api.restart !== 'function') {
    return { ok: false, message: 'This window cannot restart the local service.' }
  }
  try {
    const value = await api.restart()
    if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true) {
      return { ok: true }
    }
    const message = (value as { message?: unknown } | null)?.message
    return {
      ok: false,
      message: typeof message === 'string' && message !== '' ? message : 'The local service did not restart.',
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message !== '' ? error.message : 'The local service did not restart.',
    }
  }
}

/** The shell-built diagnostics bundle; null when there is no shell. */
export async function exportShellDiagnostics(): Promise<
  { saved: boolean; path?: string; error?: string } | null
> {
  const api = getNativeBridge()?.diagnostics
  if (api === undefined || typeof api.export !== 'function') return null
  try {
    return await api.export()
  } catch (error) {
    return { saved: false, error: error instanceof Error ? error.message : String(error) }
  }
}