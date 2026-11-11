import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AutonomyLevel } from '@h1bot/contracts'
import {
  BOT_ID,
  PARTIAL_ERROR,
  stubHarness,
  standing,
} from './harness-fixtures'
import { openTab, renderHarnessPanel } from './harness-render'

function autonomyClient(initial: AutonomyLevel) {
  let level = initial
  const autonomy = vi.fn(async (botId: string) => ({ botId, autonomy: level }))
  const setAutonomy = vi.fn(async (botId: string, next: AutonomyLevel) => {
    level = next
    return { botId, autonomy: next }
  })
  return { client: stubHarness({ autonomy, setAutonomy }), autonomy, setAutonomy }
}

describe('harness autonomy panel', () => {
  it('says when no autonomy has been read', async () => {
    const autonomy = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ autonomy }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Autonomy')

    expect(
      await screen.findByText('No bot autonomy has been read yet.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Current')).not.toBeInTheDocument()
    expect(screen.queryByText('Build bot')).not.toBeInTheDocument()
  })

  it('shows the level the runtime reports for this bot', async () => {
    const { client } = autonomyClient('act_within_limits')
    renderHarnessPanel(client)

    await screen.findByText('Nothing is waiting')
    openTab('Autonomy')

    expect(await screen.findByRole('radio', { name: /Act within limits/ })).toBeChecked()
    expect(screen.getByText('Current')).toBeInTheDocument()
    expect(screen.getByText('Build bot')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save level' })).toBeDisabled()
  })

  it('saves the level the person picked', async () => {
    const { client, setAutonomy } = autonomyClient('act_within_limits')
    renderHarnessPanel(client)

    await screen.findByText('Nothing is waiting')
    openTab('Autonomy')
    fireEvent.click(await screen.findByRole('radio', { name: /Act and report/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save level' }))

    await waitFor(() => {
      expect(setAutonomy).toHaveBeenCalledWith(BOT_ID, 'act_and_report')
    })
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Act and report/ })).toBeChecked()
    })
  })

  it('keeps the old level and explains a failed save', async () => {
    const { client } = autonomyClient('act_within_limits')
    const setAutonomy = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ ...client, setAutonomy }))

    await screen.findByText('Nothing is waiting')
    openTab('Autonomy')
    fireEvent.click(await screen.findByRole('radio', { name: /Suggest only/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save level' }))

    expect(await screen.findByText('Could not save the autonomy level.')).toBeInTheDocument()
    expect(screen.getByText('Current')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Suggest only/ })).toBeChecked()
  })
})

describe('harness standing approvals', () => {
  it('shows an honest empty list', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    openTab('Standing')

    expect(await screen.findByText('No standing approvals')).toBeInTheDocument()
    expect(screen.getByText('0 approvals')).toBeInTheDocument()
  })

  it('renders the tool, hash, uses left and expiry of each approval', async () => {
    const standingApprovals = vi.fn(async () => [standing()])
    renderHarnessPanel(stubHarness({ standingApprovals }))

    await screen.findByText('Nothing is waiting')
    openTab('Standing')

    expect(await screen.findByText('npm install')).toBeInTheDocument()
    expect(screen.getByText('hash-install-1')).toBeInTheDocument()
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
    expect(screen.getByText('Expires in 2h')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Revoke standing approval for npm install' }),
    ).toBeInTheDocument()
  })

  it('revokes the approval for this bot', async () => {
    const standingApprovals = vi.fn(async () => [standing()])
    const revokeStanding = vi.fn(async (botId: string, approvalId: string) => ({
      botId,
      approvalId,
      revoked: true,
    }))
    renderHarnessPanel(stubHarness({ standingApprovals, revokeStanding }))

    await screen.findByText('Nothing is waiting')
    openTab('Standing')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Revoke standing approval for npm install' }),
    )

    await waitFor(() => {
      expect(revokeStanding).toHaveBeenCalledWith(BOT_ID, 'standing_install')
    })
  })

  it('explains a revoke that the runtime says already happened', async () => {
    const standingApprovals = vi.fn(async () => [standing()])
    const revokeStanding = vi.fn(async (botId: string, approvalId: string) => ({
      botId,
      approvalId,
      revoked: false,
    }))
    renderHarnessPanel(stubHarness({ standingApprovals, revokeStanding }))

    await screen.findByText('Nothing is waiting')
    openTab('Standing')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Revoke standing approval for npm install' }),
    )

    expect(
      await screen.findByText('That standing approval was already gone.'),
    ).toBeInTheDocument()
  })

  it('reports when standing approvals could not be read', async () => {
    const standingApprovals = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ standingApprovals }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Standing')

    expect(await screen.findByText('No standing approvals')).toBeInTheDocument()
    expect(screen.queryByText('hash-install-1')).not.toBeInTheDocument()
  })
})
