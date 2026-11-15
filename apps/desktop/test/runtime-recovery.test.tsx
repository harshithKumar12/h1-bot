import { act } from 'react'
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LocalServerStatus } from '../src/renderer/shell/native-window'

/**
 * S10 D1: when the sidecar dies the window must stop pretending the old origin
 * still works. The shell broadcasts `restarting`, this screen blocks the app,
 * and Retry asks the shell to start a fresh server instead of reloading a dead
 * one. `main.tsx` boots on import, so the assertion has to drive the same
 * subscribe path the packaged window uses.
 */

function bridge(
  status: (listener: (value: LocalServerStatus) => void) => () => void,
  restart: () => Promise<unknown>,
) {
  return {
    window: {
      reveal: () => undefined,
      dismiss: () => undefined,
      confirmClose: () => undefined,
      minimize: () => undefined,
      toggleMaximize: () => undefined,
      onCloseRequested: () => () => undefined,
      onMaximized: () => () => undefined,
    },
    motion: { reduced: async () => true },
    deepLink: { onOpen: () => () => undefined },
    localServer: { get: () => null, status, restart },
    diagnostics: { export: async () => ({ saved: true }) },
  }
}

describe('local service recovery screen (S10 D1)', () => {
  it('blocks on a stop, offers Retry to the shell, and returns to blocking on the next stop', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    let listener: ((value: LocalServerStatus) => void) | null = null
    const restart = vi.fn(async () => ({ ok: false, message: 'The local service did not restart.' }))
    ;(globalThis as { h1bot?: unknown }).h1bot = bridge((next) => {
      listener = next
      return () => undefined
    }, restart)

    await import('../src/renderer/main')
    // Let boot settle: with no injected target it blocks once on its own. The
    // subscription below must be live before that, and stay live.
    await screen.findByText(/did not hand this window a local service address/)
    expect(listener).not.toBeNull()
    const emit = listener as unknown as (value: LocalServerStatus) => void

    act(() => emit({ state: 'restarting' }))
    expect(
      screen.getByRole('heading', { name: 'Local service stopped, restarting' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/reconnects on its own/)

    fireEvent.click(screen.getByRole('button', { name: /Retry/ }))
    expect(restart).toHaveBeenCalledTimes(1)
    // A failed manual restart keeps the window blocked with the shell's reason.
    expect(await screen.findByText('The local service did not restart.')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: /Can’t reach the local H1bot service/ }),
    ).toBeInTheDocument()

    // The supervisor may start another attempt; the screen must not be stuck.
    act(() => emit({ state: 'restarting' }))
    expect(
      screen.getByRole('heading', { name: 'Local service stopped, restarting' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry/ })).toBeEnabled()
  })
})
