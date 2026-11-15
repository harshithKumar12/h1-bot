import { createRoot } from 'react-dom/client'
import '@h1bot/design-tokens/css'
import './styles/theme.css'
import './styles/app.css'
import { App } from './App'
import type { DesktopDeps } from './data/types'
import { configureLinks } from './config/links'
import { transcriptionFlag } from './config/flags'
import { WindowShell } from './components/window/WindowShell'
import { ServiceErrorPage } from './components/system/ServiceErrorPage'
import { getNativeBridge, type LocalServerState } from './shell/native-window'
import { createLiveDesktop, readInjectedServer } from '../bridge/live'
import { HttpHarnessClient } from '../bridge/harness'
import { exportShellDiagnostics, restartLocalServer, subscribeLocalServerStatus } from './runtime-status'

interface StartupDiagnostics {
  readonly generatedAt: string
  readonly kind: 'desktop-startup'
  readonly reason: string
  readonly service: string | null
  readonly error: { readonly name: string; readonly message: string } | null
  readonly renderer: { readonly mode: string; readonly userAgent: string }
}

function downloadJson(value: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

const RESTARTING_TITLE = 'Local service stopped, restarting'

function fallbackDiagnostics(reason: string, service: string | null, error: unknown): StartupDiagnostics {
  const target = readInjectedServer()
  const token = target?.token
  const redact = (value: string): string =>
    typeof token === 'string' && token !== '' ? value.split(token).join('[redacted]') : value
  return {
    generatedAt: new Date().toISOString(),
    kind: 'desktop-startup',
    reason,
    service,
    error: error instanceof Error ? { name: error.name, message: redact(error.message) } : null,
    renderer: { mode: import.meta.env.MODE, userAgent: navigator.userAgent },
  }
}

/**
 * The shell builds the richer bundle (versions, paths, supervisor log). A
 * browser has no shell, so the renderer's own safe report is downloaded.
 */
function exportDiagnostics(reason: string, service: string | null, error: unknown): void {
  void (async () => {
    const shellResult = await exportShellDiagnostics()
    if (shellResult !== null) return
    downloadJson(fallbackDiagnostics(reason, service, error), 'h1bot-startup-diagnostics.json')
  })()
}

/**
 * Boot: a dev preview from `?preview=…`, otherwise the real local service. There
 * is no mock fallback. If the service is missing or does not answer, the window
 * blocks with a retry and a diagnostics export instead of showing sample data.
 *
 * The sidecar can also die while the window lives. The shell supervisor then
 * starts a replacement on a new port; the status subscription below blocks the
 * window during the gap, the shell reloads it at the new target, and Retry asks
 * the shell for a fresh start instead of reloading a dead origin.
 */
async function start(): Promise<void> {
  const now = Date.now()
  const container = document.getElementById('root')
  if (container === null) throw new Error('Renderer root element is missing')
  const root = createRoot(container)

  const phase: { current: LocalServerState } = { current: 'starting' }

  const block = (state: LocalServerState, reason: string, detail: string | undefined): void => {
    root.render(
      <WindowShell>
        {() => (
          <ServiceErrorPage
            {...(state === 'restarting' ? { title: RESTARTING_TITLE } : {})}
            reason={reason}
            {...(detail === undefined ? {} : { detail })}
            onRetry={retry}
            onExportDiagnostics={() => exportDiagnostics(reason, detail ?? null, null)}
          />
        )}
      </WindowShell>,
    )
  }

  const blockRestarting = (): void =>
    block(
      'restarting',
      'H1bot’s local service stopped. It is starting again on this computer; this window reconnects on its own.',
      undefined,
    )

  const retry = (): void => {
    void (async () => {
      const api = getNativeBridge()?.localServer
      if (api === undefined || typeof api.restart !== 'function') {
        globalThis.location.reload()
        return
      }
      const result = await restartLocalServer()
      // On success the shell reloads this window at the new target. Only a
      // failed restart stays on the blocking screen.
      if (!result.ok) block('failed', result.message ?? 'The local service did not restart.', undefined)
    })()
  }

  // Subscribe before the first request so a stop during boot is not missed.
  subscribeLocalServerStatus((status) => {
    phase.current = status.state
    if (status.state === 'restarting') {
      blockRestarting()
      return
    }
    if (status.state === 'failed') {
      block(
        'failed',
        'The local service stopped and could not restart. Retry starts it again; your bots and task history are still on this computer.',
        undefined,
      )
    }
    // `ready`: the shell reloads the window at the new target itself, so the
    // new page boots against a live server instead of this dead origin.
  })

  if (import.meta.env.DEV) {
    const { readPreview } = await import('./dev/preview')
    const preview = readPreview(globalThis.location.search, now)
    if (preview !== null) {
      const { createDesktopDeps } = await import('./data/mock-workspace')
      const deps: DesktopDeps = await createDesktopDeps(preview.deps)
      root.render(<App deps={deps} initialScreen={preview.screen} initialSignInState={preview.signInState} />)
      return
    }
  }

  const target = readInjectedServer()
  if (target === null) {
    if (phase.current === 'restarting') {
      blockRestarting()
      return
    }
    block(
      'failed',
      'The desktop shell did not hand this window a local service address. Start the app from H1bot, not from a browser.',
      undefined,
    )
    return
  }

  try {
    const live = await createLiveDesktop({ target, transcription: transcriptionFlag(import.meta.env.VITE_H1BOT_TRANSCRIPTION) })
    configureLinks(live.links)
    const deps: DesktopDeps = {
      ...live.deps,
      harness: new HttpHarnessClient(live.backend.client),
    }
    root.render(<App deps={deps} initialScreen="starting" />)
  } catch (error) {
    // A stop that the supervisor is already recovering keeps the restarting
    // screen; a failure to reach a server that is supposed to be up is final.
    if (phase.current === 'restarting') {
      blockRestarting()
      return
    }
    block(
      'failed',
      'The local service did not answer. It may still be starting, or it stopped. Retry in a moment.',
      target.url,
    )
  }
}

void start()
