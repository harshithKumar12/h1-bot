import { act } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/renderer/App'
import { WindowShell, type WindowControls } from '../src/renderer/components/window/WindowShell'
import {
  getNativeBridge,
  type DeepLinkPayload,
  type NativeBridge,
} from '../src/renderer/shell/native-window'
import { makeDeps } from './helpers'

type Listener<T> = (value: T) => void

interface FakeBridge {
  readonly bridge: NativeBridge
  readonly emitCloseRequested: () => void
  readonly emitMaximized: (value: boolean) => void
  readonly emitDeepLink: (payload: DeepLinkPayload) => void
  readonly windowListeners: () => number
}

function makeBridge(nativeWindowControls: NativeBridge['nativeWindowControls'] = false): FakeBridge {
  const closeRequested = new Set<Listener<void>>()
  const maximized = new Set<Listener<boolean>>()
  const deepLinks = new Set<Listener<DeepLinkPayload>>()

  const bridge: NativeBridge = {
    nativeWindowControls,
    window: {
      reveal: vi.fn(),
      dismiss: vi.fn(),
      confirmClose: vi.fn(),
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      onCloseRequested: (listener) => {
        closeRequested.add(listener)
        return () => closeRequested.delete(listener)
      },
      onMaximized: (listener) => {
        maximized.add(listener)
        return () => maximized.delete(listener)
      },
    },
    motion: { reduced: () => Promise.resolve(false) },
    deepLink: {
      onOpen: (listener) => {
        deepLinks.add(listener)
        return () => deepLinks.delete(listener)
      },
    },
  }

  return {
    bridge,
    emitCloseRequested: () => closeRequested.forEach((listener) => listener()),
    emitMaximized: (value) => maximized.forEach((listener) => listener(value)),
    emitDeepLink: (payload) => deepLinks.forEach((listener) => listener(payload)),
    windowListeners: () => closeRequested.size + maximized.size,
  }
}

function install(value: unknown): void {
  Object.defineProperty(globalThis, 'h1bot', { configurable: true, writable: true, value })
}

afterEach(() => {
  delete (globalThis as { h1bot?: unknown }).h1bot
})

function renderShell(bridge: NativeBridge): { controls: () => WindowControls } {
  let controls: WindowControls | null = null
  render(
    <WindowShell>
      {(value) => {
        controls = value
        return <p>content</p>
      }}
    </WindowShell>,
  )
  return {
    controls: () => {
      if (controls === null) throw new Error('children were not rendered')
      return controls
    },
  }
}

describe('native bridge detection', () => {
  it('is absent in a plain browser', () => {
    expect(getNativeBridge()).toBeNull()
    expect(getNativeBridge({})).toBeNull()
    expect(getNativeBridge(null)).toBeNull()
  })

  it('rejects a partial or hostile bridge rather than trusting it', () => {
    const { bridge } = makeBridge()

    expect(getNativeBridge({ h1bot: {} })).toBeNull()
    expect(getNativeBridge({ h1bot: { ...bridge, window: undefined } })).toBeNull()
    expect(getNativeBridge({ h1bot: { ...bridge, motion: {} } })).toBeNull()
    expect(
      getNativeBridge({ h1bot: { ...bridge, window: { ...bridge.window, dismiss: 'yes' } } }),
    ).toBeNull()
    expect(getNativeBridge({ h1bot: bridge })).toBe(bridge)
  })
})

describe('WindowShell with the native shell (S9)', () => {
  it('starts idle because the OS window already animated itself in', () => {
    const fake = makeBridge()
    install(fake.bridge)

    renderShell(fake.bridge)

    expect(document.querySelector('.window')).toHaveAttribute('data-motion', 'idle')
  })

  it('draws plain caption buttons when the shell does not report native controls', () => {
    const fake = makeBridge()
    install(fake.bridge)

    renderShell(fake.bridge)

    expect(document.querySelector('.window')).toHaveAttribute('data-window-controls', 'fallback')
    expect(screen.getByRole('button', { name: 'Close window' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Minimize window' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Maximize window' })).toBeInTheDocument()
  })

  it('reserves the caption area and draws nothing when the shell reports native controls', () => {
    const fake = makeBridge(true)
    install(fake.bridge)

    renderShell(fake.bridge)

    expect(document.querySelector('.window')).toHaveAttribute('data-window-controls', 'native')
    expect(screen.queryByRole('button', { name: 'Close window' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Window controls' })).not.toBeInTheDocument()
  })

  it('reserves the caption area when the preload reports the object form', () => {
    // The preload exposes `{ overlay, inset, height }`, not a boolean: treating
    // that object as falsy was the duplicate-caption-row bug.
    const fake = makeBridge({ overlay: true, inset: false, height: 40 })
    install(fake.bridge)

    renderShell(fake.bridge)

    expect(document.querySelector('.window')).toHaveAttribute('data-window-controls', 'native')
    expect(screen.queryByRole('group', { name: 'Window controls' })).not.toBeInTheDocument()
  })

  it('closes through the shell without shrinking an inner surface', () => {
    const fake = makeBridge()
    install(fake.bridge)
    const { controls } = renderShell(fake.bridge)

    act(() => controls().close())

    expect(fake.bridge.window.dismiss).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('H1Bot is closed')).not.toBeInTheDocument()
  })

  it('minimizes and maximizes the real window', () => {
    const fake = makeBridge()
    install(fake.bridge)
    const { controls } = renderShell(fake.bridge)

    act(() => controls().minimize())
    act(() => controls().toggleMaximize())

    expect(fake.bridge.window.minimize).toHaveBeenCalledTimes(1)
    expect(fake.bridge.window.toggleMaximize).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /Restore window/ })).not.toBeInTheDocument()
  })

  it('mirrors the shell maximize state instead of guessing locally', () => {
    const fake = makeBridge()
    install(fake.bridge)
    renderShell(fake.bridge)

    act(() => fake.emitMaximized(true))
    expect(document.querySelector('.window')).toHaveClass('window--maximized')

    act(() => fake.emitMaximized(false))
    expect(document.querySelector('.window')).not.toHaveClass('window--maximized')
  })

  it('confirms an OS close request so the shell can animate out', () => {
    const fake = makeBridge()
    install(fake.bridge)
    renderShell(fake.bridge)

    act(() => fake.emitCloseRequested())

    expect(fake.bridge.window.confirmClose).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes from the shell when the window unmounts', () => {
    const fake = makeBridge()
    install(fake.bridge)
    let controls: WindowControls | null = null
    const view = render(
      <WindowShell>
        {(value) => {
          controls = value
          return null
        }}
      </WindowShell>,
    )
    expect(fake.windowListeners()).toBe(2)

    view.unmount()

    expect(fake.windowListeners()).toBe(0)
    expect(controls).not.toBeNull()
  })
})

describe('browser deep-link hand-off in the app (K3)', () => {
  it('shows the returned pairing code without minting another one', async () => {
    const fake = makeBridge()
    install(fake.bridge)
    const deps = await makeDeps()
    const createCode = vi.spyOn(deps.pairing, 'createCode')

    render(<App deps={deps} />)

    act(() => fake.emitDeepLink({ kind: 'pair', code: 'ABCD1234', state: 'round-trip' }))

    expect(screen.getByRole('heading', { name: 'Pair this computer' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pairing code A B C D 1 2 3 4')).toHaveTextContent('ABCD1234')
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for approval in your browser.')
    expect(createCode).not.toHaveBeenCalled()
  })

  it('ignores the auth link kind, which carries no pairing code for this screen', async () => {
    const fake = makeBridge()
    install(fake.bridge)
    const deps = await makeDeps()

    render(<App deps={deps} />)

    act(() => fake.emitDeepLink({ kind: 'auth', code: 'ABCD1234', state: null }))

    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeInTheDocument()
  })
})
