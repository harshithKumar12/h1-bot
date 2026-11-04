import { act } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../src/renderer/App'
import { DeviceAuthorizationPage, type DeviceState } from '../src/renderer/components/signin/DeviceAuthorizationPage'
import { makeDeps } from './helpers'

describe('sign-in handoff (D11)', () => {
  it('moves from browser to email, pairing and the workspace on success', async () => {
    const deps = await makeDeps()
    vi.useFakeTimers()
    render(<App deps={deps} />)

    fireEvent.click(screen.getByRole('button', { name: /Continue in browser/ }))
    expect(screen.getByText('Waiting for your browser. This window updates by itself.')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(900)
    })
    expect(screen.getByText('Check your inbox and select the link we sent. This page updates by itself.')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(700)
    })
    expect(screen.getByText('Pairing this computer...')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.getByRole('button', { name: /You're in/ })).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Ledger' })).toBeInTheDocument()
  })

  it('cancels a pending sign-in', async () => {
    const deps = await makeDeps()
    vi.useFakeTimers()
    render(<App deps={deps} />)

    fireEvent.click(screen.getByRole('button', { name: /Continue in browser/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeEnabled()
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.queryByRole('complementary', { name: 'Bots' })).not.toBeInTheDocument()
  })
})

function renderDevice(state: DeviceState) {
  const handlers = {
    onCopyCode: vi.fn(),
    onOpenPage: vi.fn(),
    onApprove: vi.fn(),
    onOpenWorkspace: vi.fn(),
    onNewCode: vi.fn(),
    onBack: vi.fn(),
  }
  render(<DeviceAuthorizationPage code="ABC-234" state={state} copied={false} {...handlers} />)
  return handlers
}

describe('device authorization (D11)', () => {
  it('shows a single-use code and the browser page action', () => {
    const handlers = renderDevice('waiting')

    expect(screen.getByRole('heading', { name: 'Pair this computer' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pairing code A B C - 2 3 4')).toHaveTextContent('ABC-234')
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for approval in your browser.')
    expect(screen.getByRole('list', { name: 'Pairing progress' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open the browser page' }))
    expect(handlers.onOpenPage).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    expect(handlers.onCopyCode).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'I approved it' }))
    expect(handlers.onApprove).toHaveBeenCalledTimes(1)
  })

  it('opens the workspace once approved', () => {
    const handlers = renderDevice('approved')

    expect(screen.getByRole('status')).toHaveTextContent('This computer is paired. Opening your workspace...')
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }))
    expect(handlers.onOpenWorkspace).toHaveBeenCalledTimes(1)
  })

  it('issues a new code after expiry', () => {
    const handlers = renderDevice('expired')

    expect(screen.getByRole('status')).toHaveTextContent('This code expired.')
    fireEvent.click(screen.getByRole('button', { name: 'Get a new code' }))
    expect(handlers.onNewCode).toHaveBeenCalledTimes(1)
  })

  it('completes pairing and opens the workspace from the app', async () => {
    const deps = await makeDeps()
    vi.useFakeTimers()
    render(<App deps={deps} initialScreen="device" />)

    fireEvent.click(screen.getByRole('button', { name: 'I approved it' }))
    expect(screen.getByText('This computer is paired. Opening your workspace...')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(900)
    })
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
  })
})
