import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SignInPage, type SignInState } from '../src/renderer/components/signin/SignInPage'

function renderSignIn(state: SignInState) {
  const handlers = {
    onContinue: vi.fn(),
    onCancel: vi.fn(),
    onOpenPageAgain: vi.fn(),
    onCopyLink: vi.fn(),
    onResendEmail: vi.fn(),
    onManageComputers: vi.fn(),
    onManagePlan: vi.fn(),
    onPairWithCode: vi.fn(),
  }
  const result = render(<SignInPage state={state} copied={false} {...handlers} />)
  return { ...result, handlers }
}

describe('sign-in states (D11)', () => {
  it('starts idle with the browser handoff explained', () => {
    renderSignIn('idle')

    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent('Ready when you are. Sign-in happens in your browser.')
    expect(screen.getAllByText('(pending)')).toHaveLength(3)
    expect(screen.getByText('10-day free trial')).toBeInTheDocument()
  })

  it('waits for the browser with recovery links', () => {
    renderSignIn('waiting_for_browser')

    expect(screen.getByRole('button', { name: /Waiting for browser/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Open the page again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.getAllByText('(in progress)')).toHaveLength(1)
  })

  it('asks the user to verify their email', () => {
    renderSignIn('email_unverified')

    expect(screen.getByRole('status')).toHaveTextContent('Check your inbox and select the link we sent.')
    expect(screen.getByRole('button', { name: 'Resend email' })).toBeInTheDocument()
    expect(screen.getAllByText('(done)')).toHaveLength(1)
  })

  it('shows pairing progress', () => {
    renderSignIn('pairing')

    expect(screen.getByRole('status')).toHaveTextContent('Pairing this computer...')
    expect(screen.getAllByText('(done)')).toHaveLength(2)
    expect(screen.getAllByText('(in progress)')).toHaveLength(1)
  })

  it('confirms success with every step done', () => {
    renderSignIn('success')

    expect(screen.getByRole('button', { name: /You're in/ })).toBeDisabled()
    expect(screen.getAllByText('(done)')).toHaveLength(3)
  })

  it('offers the link again when the browser did not open', () => {
    renderSignIn('browser_failed')

    expect(screen.getByRole('status')).toHaveTextContent("We couldn't open your browser.")
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument()
  })

  it('returns to the start after a timeout', () => {
    renderSignIn('timed_out')

    expect(screen.getByRole('status')).toHaveTextContent('That took too long. Start again.')
    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeEnabled()
  })

  it('points at computer management when the device limit is reached', () => {
    const { handlers } = renderSignIn('device_limit')

    expect(screen.getByRole('status')).toHaveTextContent('maximum number of computers')
    fireEvent.click(screen.getByRole('button', { name: 'Manage computers' }))
    expect(handlers.onManageComputers).toHaveBeenCalledTimes(1)
  })

  it('points at the plan when a trial was already used', () => {
    const { handlers } = renderSignIn('trial_unavailable')

    expect(screen.getByRole('status')).toHaveTextContent('A trial was already used on this account.')
    fireEvent.click(screen.getByRole('button', { name: 'Manage plan' }))
    expect(handlers.onManagePlan).toHaveBeenCalledTimes(1)
  })

  it('blocks first sign-in while offline', () => {
    renderSignIn('offline')

    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Pair with a code' })).not.toBeInTheDocument()
  })

  it('hands off to the browser and to pairing', () => {
    const { handlers } = renderSignIn('idle')

    fireEvent.click(screen.getByRole('button', { name: /Continue in browser/ }))
    expect(handlers.onContinue).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Pair with a code' }))
    expect(handlers.onPairWithCode).toHaveBeenCalledTimes(1)
  })
})
