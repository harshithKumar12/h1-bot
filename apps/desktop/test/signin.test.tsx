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

    expect(screen.getByRole('heading', { name: 'Your agents. Your keys. Your machine.' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeEnabled()
    expect(
      screen.getByText('H1bot runs on this computer, keeps your key local, and asks before it acts.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter a code' })).toBeInTheDocument()
    expect(screen.queryByText('(pending)')).not.toBeInTheDocument()
  })

  it('waits for the browser with recovery links', () => {
    renderSignIn('waiting_for_browser')

    expect(screen.getByRole('heading', { name: 'Waiting for the browser' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your browser.')
    expect(screen.getByRole('button', { name: 'Open the page again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Continue in browser' })).not.toBeInTheDocument()
  })

  it('asks the user to verify their email', () => {
    renderSignIn('email_unverified')

    expect(screen.getByRole('status')).toHaveTextContent('Check your inbox and open the link we sent.')
    expect(screen.getByRole('button', { name: 'Resend email' })).toBeInTheDocument()
  })

  it('reports pairing progress', () => {
    renderSignIn('pairing')

    expect(screen.getByRole('heading', { name: 'Waiting for the browser' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Pairing this computer')
    expect(screen.queryByRole('button', { name: 'Continue in browser' })).not.toBeInTheDocument()
  })

  it('confirms success', () => {
    renderSignIn('success')

    expect(screen.getByRole('heading', { name: 'This computer is paired' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('This computer is paired.')
    expect(screen.queryByRole('button', { name: 'Continue in browser' })).not.toBeInTheDocument()
  })

  it('offers the link again when the browser did not open', () => {
    renderSignIn('browser_failed')

    expect(screen.getByRole('status')).toHaveTextContent('The browser did not open.')
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Continue in browser/ })).toBeEnabled()
  })

  it('returns to the start after a timeout', () => {
    renderSignIn('timed_out')

    expect(screen.getByRole('status')).toHaveTextContent('That took too long. Start again when you are ready.')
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

    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('You are offline.')
    expect(screen.queryByRole('button', { name: /Continue in browser/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enter a code' })).not.toBeInTheDocument()
  })

  it('hands off to the browser and to pairing', () => {
    const { handlers } = renderSignIn('idle')

    fireEvent.click(screen.getByRole('button', { name: /Continue in browser/ }))
    expect(handlers.onContinue).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Enter a code' }))
    expect(handlers.onPairWithCode).toHaveBeenCalledTimes(1)
  })
})
