import { act } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../src/renderer/App'
import { WindowShell } from '../src/renderer/components/window/WindowShell'
import { makeDeps } from './helpers'

describe('window chrome (D5)', () => {
  it('minimizes and restores the window', async () => {
    const deps = await makeDeps()
    render(<App deps={deps} />)

    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore window' }))

    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeInTheDocument()
  })

  it('toggles maximize and reports the state', async () => {
    const deps = await makeDeps()
    render(<App deps={deps} />)

    const maximize = screen.getByRole('button', { name: 'Maximize window' })
    expect(maximize).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(maximize)
    expect(screen.getByRole('button', { name: 'Restore window size' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Restore window size' }))
    expect(screen.getByRole('button', { name: 'Maximize window' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('animates closed, then reopens where the user left off', async () => {
    const deps = await makeDeps()
    vi.useFakeTimers()
    render(<App deps={deps} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close window' }))
    act(() => {
      vi.advanceTimersByTime(400)
    })

    expect(screen.getByRole('heading', { name: 'H1bot is closed' })).toBeInTheDocument()
    expect(screen.getByText('Your bots and task history stay on this computer.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reopen window' }))
    expect(
      screen.getByRole('heading', { name: 'Your agents. Your keys. Your machine.' }),
    ).toBeInTheDocument()
  })

  it('replays the open and close animation from the dev preview control', async () => {
    vi.useFakeTimers()
    render(
      <WindowShell devTools>
        {() => <p>content</p>}
      </WindowShell>,
    )

    const windowEl = screen.getByLabelText('H1bot window')
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(windowEl).toHaveAttribute('data-motion', 'idle')

    fireEvent.click(screen.getByRole('button', { name: 'Replay open animation' }))
    expect(windowEl).toHaveAttribute('data-motion', 'opening')
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(windowEl).toHaveAttribute('data-motion', 'idle')

    fireEvent.click(screen.getByRole('button', { name: 'Replay close animation' }))
    expect(windowEl).toHaveAttribute('data-motion', 'closing')
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(screen.getByRole('heading', { name: 'H1bot is closed' })).toBeInTheDocument()
  })

  it('hides the motion preview unless dev tools are enabled', () => {
    render(
      <WindowShell>
        {() => <p>content</p>}
      </WindowShell>,
    )

    expect(screen.queryByLabelText('Developer window-motion preview')).not.toBeInTheDocument()
  })

  it('cuts straight to the closed state under reduced motion', async () => {
    const deps = await makeDeps()
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    } as MediaQueryList)

    render(<App deps={deps} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }))

    // No timer advance: the reduced-motion path closes synchronously.
    expect(screen.getByRole('heading', { name: 'H1bot is closed' })).toBeInTheDocument()
  })
})
