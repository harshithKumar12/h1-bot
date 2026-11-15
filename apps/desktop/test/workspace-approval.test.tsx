import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NOW, makeDeps, renderWorkspace } from './helpers'

describe('approval prompts (D14)', () => {
  it('shows the exact operation, workspace and reason before a decision', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const card = screen.getByRole('region', { name: 'Approval needed' })
    expect(within(card).getByText('npm install --save-dev @types/node@22.7.5')).toBeInTheDocument()
    expect(within(card).getByText('C:\\Users\\preview\\Projects\\build')).toBeInTheDocument()
    expect(within(card).getByText(/lifecycle scripts/)).toBeInTheDocument()
  })

  it('sends an approval to RuntimePort and collapses the card', async () => {
    const deps = await makeDeps()
    const approve = vi.spyOn(deps.runtime, 'approve')
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

    await waitFor(() => {
      expect(approve).toHaveBeenCalledWith(expect.any(String), 'req_mock_build_1', 'approved')
    })

    const settled = await within(
      screen.getByRole('region', { name: 'Conversation with Build bot' }),
    ).findByRole('status')
    expect(settled).toHaveTextContent(/Approved at/)
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument()
    expect(await screen.findByText('Approved')).toBeInTheDocument()
  })

  it('sends a rejection to RuntimePort and keeps the bot needing attention', async () => {
    const deps = await makeDeps()
    const approve = vi.spyOn(deps.runtime, 'approve')
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))

    await waitFor(() => {
      expect(approve).toHaveBeenCalledWith(expect.any(String), 'req_mock_build_1', 'rejected')
    })

    expect(await screen.findByText(/Rejected at/)).toBeInTheDocument()
    expect(await screen.findByText('Rejected')).toBeInTheDocument()
  })

  it('counts pending approvals on the bot row and in the thread header', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const bots = screen.getByRole('complementary', { name: 'Bots' })
    expect(within(bots).getByRole('button', { name: /1 approval needed/ })).toBeInTheDocument()

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    const chip = within(thread).getByRole('button', { name: '1 approval needed' })
    fireEvent.click(chip)

    expect(within(thread).getByRole('region', { name: 'Approval needed' })).toBeInTheDocument()
  })

  it('does not count an expired approval, and offers no decision for it', async () => {
    const deps = await makeDeps()
    const items = deps.threads.bot_build ?? []
    // A crash can leave the ask unresolved in the log; the durable state says
    // it can no longer be answered (S10 D2).
    deps.threads.bot_build = items.map((item) =>
      item.kind === 'approval' ? { ...item, expired: true, decidedAt: NOW } : item,
    )
    renderWorkspace(deps)

    const bots = screen.getByRole('complementary', { name: 'Bots' })
    expect(within(bots).queryByRole('button', { name: /approval needed/ })).not.toBeInTheDocument()

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    expect(within(thread).queryByRole('button', { name: /approval needed/ })).not.toBeInTheDocument()
    expect(within(thread).getByText(/Expired at/)).toBeInTheDocument()
    expect(within(thread).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(within(thread).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument()
    // Nothing can settle the park any more, so the header offers the way on
    // instead of claiming an approval is still waiting (S10 D2).
    expect(await within(thread).findByText('Paused')).toBeInTheDocument()
  })

  it('resumes a task parked on an ask that can no longer be answered', async () => {
    const deps = await makeDeps()
    deps.threads.bot_build = (deps.threads.bot_build ?? []).map((item) =>
      item.kind === 'approval' ? { ...item, expired: true, decidedAt: NOW } : item,
    )
    const transition = vi.spyOn(deps.runtime, 'transition')
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    fireEvent.click(await within(thread).findByRole('button', { name: 'Resume task' }))

    await waitFor(() => {
      expect(transition).toHaveBeenCalledWith(expect.any(String), 'running')
    })
    expect(await screen.findByText('Task resumed')).toBeInTheDocument()
  })
})
