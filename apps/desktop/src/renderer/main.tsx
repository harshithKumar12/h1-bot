import { createRoot } from 'react-dom/client'
import '@h1bot/design-tokens/css'
import './styles/theme.css'
import './styles/app.css'
import { App } from './App'
import { createDesktopDeps } from './data/mock-workspace'
import type { DesktopDeps } from './data/types'
import { readPreview } from './dev/preview'
import { configureLinks } from './config/links'
import { getNativeBridge } from './shell/native-window'
import { createLiveDesktop, readInjectedServer } from '../bridge/live'

/**
 * Prefer the real local server when the desktop shell exposes one (the shell
 * starts it and injects the URL + launch token before the renderer runs).
 *
 * The mock workspace is a development aid only. A packaged build never falls
 * back to it: the shell's preload marks the build (`__H1BOT_PACKAGED__`), and a
 * startup failure is reported back to the shell, which replaces the window with
 * its error page and a diagnostics export.
 */
async function resolveDeps(preview: ReturnType<typeof readPreview>): Promise<DesktopDeps> {
  const target = readInjectedServer()
  const previewing = import.meta.env.DEV && new URLSearchParams(globalThis.location.search).has('preview')
  if (target !== null && !previewing) {
    try {
      const live = await createLiveDesktop({ target })
      configureLinks(live.links)
      return live.deps
    } catch (error) {
      if (isPackaged()) {
        getNativeBridge()?.startup?.failed(error instanceof Error ? error.message : String(error))
        // Render nothing: the shell is already navigating to its error page.
        return new Promise<DesktopDeps>(() => undefined)
      }
      // A dev server may still be starting; the mock keeps the shell usable.
    }
  } else if (isPackaged() && !previewing) {
    getNativeBridge()?.startup?.failed('The desktop shell did not provide a local server.')
    return new Promise<DesktopDeps>(() => undefined)
  }
  return createDesktopDeps(preview.deps)
}

/** True only inside an installed build whose shell said so through the preload. */
function isPackaged(): boolean {
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the shell's contract name
  return (globalThis as { __H1BOT_PACKAGED__?: unknown }).__H1BOT_PACKAGED__ === true
}

async function start(): Promise<void> {
  const now = Date.now()
  const preview = readPreview(globalThis.location.search, now)
  const deps = await resolveDeps(preview)
  const container = document.getElementById('root')
  if (container === null) throw new Error('Renderer root element is missing')
  createRoot(container).render(
    <App deps={deps} initialScreen={preview.screen} initialSignInState={preview.signInState} />,
  )
}

void start()
