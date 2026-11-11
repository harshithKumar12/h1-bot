import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PricingPage } from '../src/pages/PricingPage'
import { DownloadPage } from '../src/pages/DownloadPage'
import { DevicePage } from '../src/pages/DevicePage'
import { AccountPage } from '../src/pages/AccountPage'
import { BillingPage } from '../src/pages/BillingPage'
import { ChangePlanPage } from '../src/pages/ChangePlanPage'
import { SignUpPage } from '../src/pages/SignUpPage'
import { NotFoundPage } from '../src/pages/NotFoundPage'
import { api } from '../src/api'
import { setSession } from '../src/session'

/** Flushes the promise chains the pages start in effects and on submit. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  setSession(null)
  window.location.hash = ''
})

afterEach(cleanup)

describe('pricing page (W6)', () => {
  test('shows the three PRD plans with the configured currency', () => {
    render(<PricingPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Simple plans, your own model key.',
    )
    // No currency is configured in this repository (docs/DECISIONS.md), so the
    // price is a neutral number rather than a guessed symbol.
    expect(screen.getAllByText('299').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2,599').length).toBeGreaterThan(0)
    expect(screen.getByText('Up to 2 bots')).toBeTruthy()
    expect(screen.getAllByText('Up to 10 bots').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Up to 50 bots').length).toBeGreaterThan(0)
  })

  test('states the trial length the PRD sets, not the stale 7 days', () => {
    render(<PricingPage />)
    expect(screen.getByRole('heading', { name: /try it for 10 days/i })).toBeTruthy()
    expect(screen.queryByText(/7 days/i)).toBeNull()
  })

  test('does not claim a currency and explains the Free fallback', () => {
    render(<PricingPage />)
    // The currency is undecided (docs/DECISIONS.md 2), so the page must not
    // assert dollars; it points at the provider instead.
    expect(screen.queryByText(/US dollars/i)).toBeNull()
    expect(screen.getByText(/currency is not configured in this build/i)).toBeTruthy()
    expect(screen.getByText(/falls back to Free/i)).toBeTruthy()
  })

  test('every trial link points at sign-up', () => {
    render(<PricingPage />)
    const links = screen.getAllByRole('link', { name: /start free trial/i })
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(link.getAttribute('href')).toBe('#/signup')
  })

  test('offers exactly the three plans and no per-seat pricing', () => {
    render(<PricingPage />)
    expect(screen.queryByText(/per seat/i)).toBeNull()
    expect(screen.queryByText(/contact sales/i)).toBeNull()
    for (const name of ['Free', 'Monthly', 'Yearly']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy()
    }
  })
})

describe('download page (W3)', () => {
  test('offers both installers and marks the detected one', () => {
    render(<DownloadPage />)
    expect(screen.getByRole('heading', { name: 'Windows' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'macOS' })).toBeTruthy()
    // At most one card is marked as this computer: a wrong guess hides nothing.
    expect(screen.queryAllByText('Your computer').length).toBeLessThanOrEqual(1)
  })

  test('links nothing until the control plane publishes a release', async () => {
    render(<DownloadPage />)
    await settle()

    expect(screen.getAllByText(/First build not published yet/i)).toHaveLength(2)
    const buttons = screen.getAllByRole('button', { name: /not available yet/i })
    expect(buttons).toHaveLength(2)
    for (const button of buttons) expect(button.hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('link', { name: /download the \./i })).toBeNull()
  })

  test('explains the post-download path instead of claiming a live release', () => {
    render(<DownloadPage />)
    expect(screen.getByRole('heading', { name: /installer appears here/i })).toBeTruthy()
    expect(screen.getByRole('link', { name: /what happens after downloading/i })).toBeTruthy()
  })
})

describe('device authorization (W7)', () => {
  test('a signed-out visitor is asked to sign in first', () => {
    render(<DevicePage code="ABCD-1234" />)
    expect(screen.getByRole('heading', { name: /sign in to authorize/i })).toBeTruthy()
    expect(screen.getByLabelText('Email')).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /open the h1bot app/i })).toBeNull()
  })

  test('without a code and signed out it asks for a sign-in', () => {
    render(<DevicePage />)
    expect(screen.getByRole('heading', { name: /sign in to authorize/i })).toBeTruthy()
    expect(screen.queryByText(/get a new code/i)).toBeNull()
    expect(screen.queryByText('Continue')).toBeNull()
  })

  test('a signed-in visitor gets a one-time code and a deep link, never a redeem button', async () => {
    const session = await api.signup({
      email: 'pages-device@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<DevicePage />)
    await settle()

    expect(screen.getByRole('heading', { name: /your pairing code/i })).toBeTruthy()
    expect(screen.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)).toBeTruthy()
    expect(screen.getByText(/expires at/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /get a new code/i })).toBeTruthy()

    // The hand-off is a deep link into the app: the website never redeems.
    const open = screen.getByRole('link', { name: /open the h1bot app/i })
    expect(open.getAttribute('href')).toMatch(/^h1bot:\/\/pair\?code=[A-Z2-9]{8}$/)
    expect(screen.queryByRole('button', { name: /authorize this computer/i })).toBeNull()
    expect(screen.queryByLabelText('Computer name')).toBeNull()
    expect(await api.listDevices()).toHaveLength(0)
    // Minting does not consume the code; only the app does.
    const { code } = await api.createPairingCode()
    expect((await api.pairDevice({ code, deviceName: 'Laptop' })).name).toBe('Laptop')
  })

  test('a code in the address is shown as informational, not redeemed', async () => {
    const session = await api.signup({
      email: 'pages-device-code@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<DevicePage code="ABCD-1234" />)
    await settle()

    expect(screen.getByText(/redeemed by the app, not this website/i)).toBeTruthy()
    expect(await api.listDevices()).toHaveLength(0)
  })

  test('never offers to start or resume a task', () => {
    render(<DevicePage code="ABCD-1234" />)
    expect(screen.queryByRole('button', { name: /start|run|resume|execute/i })).toBeNull()
  })
})

describe('account and billing signed out (W5)', () => {
  test('the account page asks for a sign-in instead of showing an empty shell', () => {
    render(<AccountPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your account.')
    const signIn = screen.getAllByRole('link', { name: 'Sign in' })
    expect(signIn.length).toBeGreaterThan(0)
    for (const link of signIn) expect(link.getAttribute('href')).toBe('#/signin')
    expect(screen.getByRole('link', { name: 'Start free trial' }).getAttribute('href')).toBe(
      '#/signup',
    )
  })

  test('the billing page does the same and points at the plans', () => {
    render(<BillingPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Billing.')
    const signIn = screen.getAllByRole('link', { name: 'Sign in' })
    expect(signIn.length).toBeGreaterThan(0)
    for (const link of signIn) expect(link.getAttribute('href')).toBe('#/signin')
    expect(screen.getByRole('link', { name: 'See the plans' }).getAttribute('href')).toBe(
      '#/pricing',
    )
  })
})

describe('account page signed in (W5)', () => {
  test('shows the trial, the Free allowance and the computer list', async () => {
    const session = await api.signup({ email: 'pages-account@example.com', password: 'password123' })
    setSession(session)

    render(<AccountPage />)
    await settle()

    expect(screen.getByText('Trial')).toBeTruthy()
    expect(screen.getByText('0 of 2 used')).toBeTruthy()
    expect(screen.getByText(/no computers yet/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    // The site has no controls for bots or tasks, only for the account.
    expect(screen.queryByRole('button', { name: /new bot|start task|run task/i })).toBeNull()
  })

  test('shows the account holder and saves an edited profile', async () => {
    const session = await api.signup({
      email: 'pages-profile@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<AccountPage />)
    await settle()

    // The mock derives the display name from the email's local part.
    expect(screen.getByText('Pages-profile')).toBeTruthy()
    expect(screen.getByText('pages-profile@example.com')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada Lovelace' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
    await settle()

    expect(screen.getByText('Ada Lovelace')).toBeTruthy()
    expect(screen.getByText('Your details are saved.')).toBeTruthy()
  })

  test('surfaces a validation error from the profile update', async () => {
    const session = await api.signup({
      email: 'pages-profile-bad@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<AccountPage />)
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }))
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
    await settle()

    expect(screen.getByText('Enter a valid email address.')).toBeTruthy()
  })
})

describe('billing checkout (W5)', () => {
  test('a paid plan asks the control plane for a checkout session', async () => {
    const session = await api.signup({
      email: 'pages-checkout@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<BillingPage />)
    await settle()

    const chooseButtons = screen.getAllByRole('button', { name: 'Choose this plan' })
    expect(chooseButtons).toHaveLength(2)
    fireEvent.click(chooseButtons[0]!)
    await settle()

    expect(screen.getByText(/checkout is simulated/i)).toBeTruthy()
    expect(screen.getByText(/billing\.h1bot\.local\/checkout\/monthly-/)).toBeTruthy()
  })

  test('the Free card sends the account to the cancel-and-change page', async () => {
    const session = await api.signup({
      email: 'pages-downgrade@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<BillingPage />)
    await settle()

    const freeButton = screen.getByRole('button', { name: 'Change in the billing portal' })
    expect(freeButton.hasAttribute('disabled')).toBe(false)
    fireEvent.click(freeButton)
    expect(window.location.hash).toBe('#/billing/change-plan')
  })
})

describe('cancel and change plan (DECISIONS 1)', () => {
  test('the page explains the Free fallback and the read-only rule', async () => {
    const session = await api.signup({
      email: 'pages-change@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<ChangePlanPage />)
    await settle()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Change plan.')
    expect(screen.getByText(/falls back to the Free plan/i)).toBeTruthy()
    expect(screen.getByText(/becomes read-only/i)).toBeTruthy()
    expect(screen.getByText(/history stays visible/i)).toBeTruthy()
  })

  test('opening the portal asks the control plane for a hosted session', async () => {
    const session = await api.signup({
      email: 'pages-portal@example.com',
      password: 'password123',
    })
    setSession(session)

    render(<ChangePlanPage />)
    await settle()

    fireEvent.click(screen.getByRole('button', { name: /open billing portal/i }))
    await settle()

    expect(screen.getByText(/portal is simulated/i)).toBeTruthy()
    expect(screen.getByText(/billing\.h1bot\.local\/portal\//)).toBeTruthy()
  })

  test('a signed-out visitor is asked to sign in first', () => {
    render(<ChangePlanPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Change plan.')
    expect(screen.getByText('Sign in to change or cancel the plan for this account.')).toBeTruthy()
    const action = document.querySelector('.page__actions a[href="#/signin"]')
    expect(action?.textContent).toContain('Sign in')
  })
})

describe('sign-up (W5)', () => {
  test('validates the form before calling the API', () => {
    render(<SignUpPage />)
    fireEvent.click(screen.getByRole('button', { name: /create account and start trial/i }))
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy()
    expect(screen.getByText('Use at least 8 characters.')).toBeTruthy()
    expect(window.location.hash).toBe('')
  })

  test('creates the account and lands on the account page', async () => {
    render(<SignUpPage />)
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'pages-signup@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'a long password' },
    })
    fireEvent.click(screen.getByRole('button', { name: /create account and start trial/i }))
    await settle()

    expect(window.location.hash).toBe('#/account')
  })

  test('surfaces a duplicate email from the control plane', async () => {
    await api.signup({ email: 'pages-dupe@example.com', password: 'password123' })
    render(<SignUpPage />)
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'pages-dupe@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /create account and start trial/i }))
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('already exists')
  })
})

describe('not found page', () => {
  test('sends the visitor back to known pages', () => {
    render(<NotFoundPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('That page is not here.')
    expect(screen.getByRole('link', { name: /home page/i }).getAttribute('href')).toBe('#/')
  })
})
