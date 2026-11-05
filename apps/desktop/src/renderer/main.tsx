import { createRoot } from 'react-dom/client'
import '@h1bot/design-tokens/css'
import './styles/theme.css'
import './styles/app.css'
import { App } from './App'
import { createDesktopDeps } from './data/mock-workspace'
import type { DesktopDeps } from './data/types'
import { readPreview } from './dev/preview'
import { configureLinks } from './config/links'
import { createLiveDesktop, readInjectedServer } from '../bridge/live'

/**
 * Prefer the real local server when the desktop shell exposes one (S9 writes
 * the URL + launch token before the renderer starts). Development previews and
 * any startup failure fall back to the mock workspace instead of a blank window.
 */
async function resolveDeps(preview: ReturnType<typeof readPreview>): Promise<DesktopDeps> {
  const target = readInjectedServer()
  const previewing = import.meta.env.DEV && new URLSearchParams(globalThis.location.search).has('preview')
  if (target !== null && !previewing) {
    try {
      const live = await createLiveDesktop({ target })
      configureLinks(live.links)
      return live.deps
    } catch {
      // The server may still be starting; the mock keeps the shell usable.
    }
  }
  return createDesktopDeps(preview.deps)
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
