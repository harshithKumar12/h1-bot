import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  ALL_ROUTES_DOWN,
  approval,
  failingHarness,
  inboxMessage,
  onlyIn,
  standing,
  stubHarness,
  whyView,
} from './harness-fixtures'
import { renderHarnessPanel } from './harness-render'

/**
 * Mount-level proof: the panel really switches between the eight surfaces. Each
 * surface has its own component test for the states; this one only proves the
 * tabs are wired to them.
 */
describe('harness panel tabs', () => {
  it('mounts every surface behind its tab', async () => {
    const client = stubHarness({
      listApprovals: onlyIn('bot', [approval()]),
      standingApprovals: async () => [standing()],
      whyAutoApproved: async () => whyView(),
      listInbox: async () => [inboxMessage()],
    })
    renderHarnessPanel(client)

    expect(await screen.findByRole('heading', { name: 'Approval queue' })).toBeInTheDocument()

    const inbox = screen.getByRole('tab', { name: /^Inbox/ })
    expect(inbox).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('tab', { name: 'Bundle' }))
    expect(screen.getByText('No pre-flight bundle')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Autonomy' }))
    expect(screen.getByRole('heading', { name: 'Autonomy' })).toBeInTheDocument()
    expect(screen.getByText('Build bot')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Why' }))
    expect(screen.getByRole('heading', { name: 'Recorded tool calls' })).toBeInTheDocument()
    expect(screen.getByText('hash-read-1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Standing' }))
    expect(screen.getByRole('heading', { name: 'Standing approvals' })).toBeInTheDocument()
    expect(screen.getByText('hash-install-1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }))
    expect(screen.getByRole('heading', { name: 'Notifications' })).toBeInTheDocument()
    expect(screen.getByText('Approval requested: npm install')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Budget' }))
    expect(screen.getByRole('heading', { name: 'Budget' })).toBeInTheDocument()
    expect(screen.getByText('42,000')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Take over' }))
    expect(screen.getByRole('heading', { name: 'Workspace take-over' })).toBeInTheDocument()
    expect(screen.getByText('No one holds this workspace')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Take over' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('says the whole harness is unavailable when every route fails', async () => {
    renderHarnessPanel(failingHarness())

    expect(await screen.findByText(ALL_ROUTES_DOWN)).toBeInTheDocument()
    expect(screen.getByText('Nothing is waiting')).toBeInTheDocument()
  })

  it('moves between tabs with the arrow keys', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    const tablist = screen.getByRole('tablist', { name: 'Harness sections' })
    fireEvent.keyDown(tablist, { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Take over' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    fireEvent.keyDown(tablist, { key: 'Home' })
    expect(screen.getByRole('tab', { name: /^Inbox/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})
