import { createRoot } from 'react-dom/client'
import '@h1bot/design-tokens/css'
import './styles/theme.css'
import './styles/app.css'
import { App } from './App'
import type { DesktopDeps } from './data/types'
import { configureLinks } from './config/links'
import { WindowShell } from './components/window/WindowShell'
import { ServiceErrorPage } from './components/system/ServiceErrorPage'
import { getNativeBridge } from './shell/native-window'
import { createLiveDesktop, readInjectedServer } from '../bridge/live'
import { HttpHarnessClient } from '../bridge/harness'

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

/**
 * Boot: a dev preview from `?preview=…`, otherwise the real local service. There
 * is no mock fallback. If the service is missing or does not answer, the window
 * blocks with a retry and a diagnostics export instead of showing sample data,
 * and a packaged build also hands control back to the shell's error page.
 */
async function start(): Promise<void> {
  const now = Date.now()
  const container = document.getElementById('root')
  if (container === null) throw new Error('Renderer root element is missing')
  const root = createRoot(container)

  const fail = (reason: string, detail: string | undefined, error: unknown, service: string | null): void => {
    // A packaged build hands control back to the shell, which replaces the window
    // with its startup-error page (log, retry, diagnostics). In a browser or on the
    // dev server there is no bridge, so the renderer's own page below is the one seen.
    getNativeBridge()?.startup?.failed(reason)
    const target = readInjectedServer()
    const token = target?.token
    const redact = (value: string): string =>
      typeof token === 'string' && token !== '' ? value.split(token).join('[redacted]') : value
    const diagnostics: StartupDiagnostics = {
      generatedAt: new Date().toISOString(),
      kind: 'desktop-startup',
      reason,
      service,
      error:
        error instanceof Error
          ? { name: error.name, message: redact(error.message) }
          : null,
      renderer: { mode: import.meta.env.MODE, userAgent: navigator.userAgent },
    }
    root.render(
      <WindowShell>
        {() => (
          <ServiceErrorPage
            reason={reason}
            detail={detail}
            onRetry={() => globalThis.location.reload()}
            onExportDiagnostics={() => downloadJson(diagnostics, 'h1bot-startup-diagnostics.json')}
          />
        )}
      </WindowShell>,
    )
  }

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
    fail(
      'The desktop shell did not hand this window a local service address. Start the app from H1bot, not from a browser.',
      undefined,
      null,
      null,
    )
    return
  }

  try {
    const live = await createLiveDesktop({ target })
    configureLinks(live.links)
    const deps: DesktopDeps = {
      ...live.deps,
      harness: new HttpHarnessClient(live.backend.client),
    }
    root.render(<App deps={deps} initialScreen="starting" />)
  } catch (error) {
    fail(
      'The local service did not answer. It may still be starting, or it stopped. Retry in a moment.',
      target.url,
      error,
      target.url,
    )
  }
}

void start()
