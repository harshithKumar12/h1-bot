import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_NAME,
  PARTIAL_ERROR,
  TASK_ID,
  approval,
  onlyIn,
  stubHarness,
} from './harness-fixtures'
import { renderHarnessPanel } from './harness-render'

describe('harness approval inbox', () => {
  it('renders the tool, risk and expiry of each waiting request', async () => {
    const listApprovals = vi.fn(onlyIn('bot', [approval()]))
    renderHarnessPanel(stubHarness({ listApprovals }))

    expect(await screen.findByText(/lifecycle scripts/)).toBeInTheDocument()
    expect(screen.getByText('npm install')).toBeInTheDocument()
    expect(screen.getByText('Expires in 1h')).toBeInTheDocument()
    expect(screen.getByText('1 waiting')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve npm install' })).toBeInTheDocument()
  })

  it('records an approval with the request id, outcome and deciding person', async () => {
    const listApprovals = vi.fn(onlyIn('bot', [approval()]))
    const decide = vi.fn(async () => approval({ status: 'approved' as const }))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    fireEvent.click(await screen.findByRole('button', { name: 'Approve npm install' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith({
        taskId: TASK_ID,
        requestId: 'req_install',
        outcome: 'approved',
        decidedBy: ACCOUNT_NAME,
      })
    })
  })

  it('records a rejection with the same request id', async () => {
    const listApprovals = vi.fn(onlyIn('bot', [approval()]))
    const decide = vi.fn(async () => approval({ status: 'rejected' as const }))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    fireEvent.click(await screen.findByRole('button', { name: 'Reject npm install' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith({
        taskId: TASK_ID,
        requestId: 'req_install',
        outcome: 'rejected',
        decidedBy: ACCOUNT_NAME,
      })
    })
  })

  it('keeps the row open and explains a failed decision', async () => {
    const listApprovals = vi.fn(onlyIn('bot', [approval()]))
    const decide = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    fireEvent.click(await screen.findByRole('button', { name: 'Approve npm install' }))

    expect(
      await screen.findByText('Could not save that decision. The request is still waiting.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve npm install' })).toBeInTheDocument()
    expect(screen.getByText('1 waiting')).toBeInTheDocument()
  })

  it('shows the empty queue copy when nothing waits', async () => {
    renderHarnessPanel(stubHarness())

    expect(await screen.findByText('Nothing is waiting')).toBeInTheDocument()
    expect(screen.getByText('0 waiting')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Approve / })).not.toBeInTheDocument()
  })

  it('reports when the approval queue could not be read', async () => {
    const listApprovals = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ listApprovals }))

    expect(await screen.findByText(PARTIAL_ERROR)).toBeInTheDocument()
    expect(screen.getByText('Nothing is waiting')).toBeInTheDocument()
    expect(screen.queryByText('npm install')).not.toBeInTheDocument()
  })

  it('drops rows that a reload after a decision could not confirm', async () => {
    let reads = 0
    const listApprovals = vi.fn(async () => {
      reads += 1
      // The panel reads the bot queue and the task queue once on mount, then
      // again after the decision. The reload is the one that fails.
      if (reads > 2) throw new Error('route down')
      return [approval()]
    })
    const decide = vi.fn(async () => approval({ status: 'approved' as const }))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    fireEvent.click(await screen.findByRole('button', { name: 'Approve npm install' }))

    expect(await screen.findByText(PARTIAL_ERROR)).toBeInTheDocument()
    expect(await screen.findByText('Nothing is waiting')).toBeInTheDocument()
    expect(screen.queryByText(/lifecycle scripts/)).not.toBeInTheDocument()
  })
})
