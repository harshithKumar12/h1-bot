import { createRoot } from 'react-dom/client'
import '@h1bot/design-tokens/css'
import './styles/theme.css'
import './styles/app.css'
import { App } from './App'
import { createDesktopDeps } from './data/mock-workspace'
import { readPreview } from './dev/preview'

async function start(): Promise<void> {
  const now = Date.now()
  const preview = readPreview(globalThis.location.search, now)
  const deps = await createDesktopDeps(preview.deps)
  const container = document.getElementById('root')
  if (container === null) throw new Error('Renderer root element is missing')
  createRoot(container).render(
    <App deps={deps} initialScreen={preview.screen} initialSignInState={preview.signInState} />,
  )
}

void start()
