import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeDeps, NOW, renderWorkspace } from './helpers'
import { previewEntitlement } from '../src/renderer/data/mock-workspace'

const HOUR = 3_600_000

describe('plans, trial and expiry (D13)', () => {
  it('shows the plan name for a paid account', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(screen.getByText('Monthly plan')).toBeInTheDocument()
  })

  it('shows the remaining trial days', async () => {
    const deps = await makeDeps({ entitlement: previewEntitlement('trial', NOW) })
    renderWorkspace(deps)

    expect(screen.getByText('5 days left')).toBeInTheDocument()
    expect(screen.getByText(/Trial ends/)).toBeInTheDocument()
  })

  it('locks new bots and tasks after the trial ends, keeping history readable', async () => {
    const deps = await makeDeps({ entitlement: previewEntitlement('trial-ended', NOW) })
    const createTask = vi.spyOn(deps.runtime, 'createTask')
    renderWorkspace(deps)

    expect(screen.getAllByText('Plan expired').length).toBeGreaterThan(0)
    expect(
      screen.getByText(
        'Your trial ended. You can read your history and finish running work, but you cannot start new tasks or bots.',
      ),
    ).toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'New bot' })).toBeDisabled()

    // The thread is still readable.
    expect(
      within(screen.getByRole('region', { name: 'Conversation with Ledger' })).getByText(
        'Install the updated dependencies and fix whatever breaks.',
      ),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    const dialog = screen.getByRole('dialog', { name: 'New task' })
    expect(within(dialog).getByText(/Your trial ended/)).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Start something new' } })
    expect(within(dialog).getByRole('button', { name: 'Start task' })).toBeDisabled()
    expect(createTask).not.toHaveBeenCalled()
  })

  it('shows the offline grace banner while the lease is valid', async () => {
    const deps = await makeDeps({
      connectivity: { online: false, leaseExpiresAt: NOW + HOUR },
    })
    renderWorkspace(deps)

    expect(screen.getByText("You're offline.")).toBeInTheDocument()
    expect(screen.getByText(/H1Bot works until .* then needs to reconnect\./)).toBeInTheDocument()
    expect(screen.getByText('This PC: offline')).toBeInTheDocument()
  })

  it('asks for a reconnect once the lease has expired', async () => {
    const deps = await makeDeps({
      connectivity: { online: false, leaseExpiresAt: NOW - HOUR },
    })
    renderWorkspace(deps)

    expect(screen.getByText('Reconnect to continue.')).toBeInTheDocument()
    expect(screen.getByText(/New tasks are paused until H1Bot can check your account/)).toBeInTheDocument()
  })

  it('locks routines and integrations on plans without automation', async () => {
    const deps = await makeDeps({ entitlement: previewEntitlement('free', NOW) })
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: /^Plugins/ }))
    const dialog = screen.getByRole('dialog', { name: 'Plugins' })
    expect(within(dialog).getByText('Integrations need a paid plan.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Manage plan/ })).toBeInTheDocument()
  })
})
