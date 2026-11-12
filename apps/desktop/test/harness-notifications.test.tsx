import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  PARTIAL_ERROR,
  approval,
  inboxMessage,
  stubHarness,
} from './harness-fixtures'
import { NOW } from './helpers'
import { openTab, renderHarnessPanel } from './harness-render'

describe('harness notification feed', () => {
  it('says when nothing has been sent yet', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    openTab('Alerts')

    expect(await screen.findByText('Nothing sent yet')).toBeInTheDocument()
    expect(screen.getByText('0 messages')).toBeInTheDocument()
    expect(screen.queryByText('Sent')).not.toBeInTheDocument()
    expect(screen.queryByText('1 message')).not.toBeInTheDocument()
  })

  it('renders each inbox message with its channel and delivery state', async () => {
    const listInbox = vi.fn(async () => [inboxMessage()])
    renderHarnessPanel(stubHarness({ listInbox }))

    await screen.findByText('Nothing is waiting')
    openTab('Alerts')

    expect(
      await screen.findByText('Approval requested: npm install'),
    ).toBeInTheDocument()
    expect(screen.getByText('The bot wants to install a package.')).toBeInTheDocument()
    const row = screen.getByText('Approval requested: npm install').closest('li')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('Inbox')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('In inbox')).toBeInTheDocument()
    expect(screen.getByText('1 message')).toBeInTheDocument()
    expect(screen.getByText('req_install')).toBeInTheDocument()
  })

  it('runs the notification check and lists what it delivered', async () => {
    const tick = vi.fn(async () => ({
      notified: [approval()],
      reminders: [],
      escalations: [],
      expired: [
        approval({
          id: 'req_push',
          tool: 'git push',
          argsHash: 'hash-push-1',
          riskSummary: 'A push publishes commits to a remote.',
        }),
      ],
    }))
    renderHarnessPanel(stubHarness({ tick }))

    await screen.findByText('Nothing is waiting')
    openTab('Alerts')
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }))

    await waitFor(() => {
      expect(tick).toHaveBeenCalledWith(NOW)
    })
    expect(await screen.findByText('git push expired')).toBeInTheDocument()
    expect(
      screen.getByText('The deadline passed without an answer. Nothing was approved.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Approval resolved')).toBeInTheDocument()
    expect(screen.getAllByText('Sent')).toHaveLength(2)
    expect(screen.getByText('npm install')).toBeInTheDocument()
  })

  it('explains a notification check that failed', async () => {
    const tick = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ tick }))

    await screen.findByText('Nothing is waiting')
    openTab('Alerts')
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }))

    expect(
      await screen.findByText('Could not run the notification check.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Nothing sent yet')).toBeInTheDocument()
  })

  it('reports when the inbox could not be read', async () => {
    const listInbox = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ listInbox }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Alerts')

    expect(await screen.findByText('Nothing sent yet')).toBeInTheDocument()
    expect(
      screen.queryByText('Approval requested: npm install'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('In inbox')).not.toBeInTheDocument()
  })
})
