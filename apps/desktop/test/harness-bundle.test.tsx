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
import { openTab, renderHarnessPanel } from './harness-render'

const BUNDLE_ID = 'bundle_preflight'

function bundleRows() {
  return [
    approval({ id: 'req_install', bundleId: BUNDLE_ID }),
    approval({
      id: 'req_test',
      argsHash: 'hash-test-1',
      args: { script: 'test' },
      tool: 'npm test',
      riskSummary: 'The test script runs code from the project.',
      proposedOutcome: 'npm test',
      idempotencyKey: 'test-1',
      bundleId: BUNDLE_ID,
    }),
  ]
}

describe('harness pre-flight bundle', () => {
  it('says plainly when a task has no bundle', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    openTab('Bundle')

    expect(await screen.findByText('No pre-flight bundle')).toBeInTheDocument()
    expect(screen.queryByText('0 asks')).not.toBeInTheDocument()
  })

  it('renders each ask the runtime prepared for the task', async () => {
    const listApprovals = vi.fn(onlyIn('task', bundleRows()))
    renderHarnessPanel(stubHarness({ listApprovals }))

    await screen.findByText('Nothing is waiting')
    openTab('Bundle')

    expect(await screen.findByRole('heading', { name: 'Pre-flight bundle' })).toBeInTheDocument()
    expect(screen.getByText('2 asks')).toBeInTheDocument()
    expect(screen.getByText('npm install')).toBeInTheDocument()
    expect(screen.getAllByText('npm test')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Approve all 2 visible asks' })).toBeInTheDocument()
  })

  it('approves every open ask in the bundle with the deciding person', async () => {
    const listApprovals = vi.fn(onlyIn('task', bundleRows()))
    const decide = vi.fn(async () => approval({ status: 'approved' as const }))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    await screen.findByText('Nothing is waiting')
    openTab('Bundle')
    fireEvent.click(await screen.findByRole('button', { name: 'Approve all 2 visible asks' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledTimes(2)
    })
    expect(decide).toHaveBeenNthCalledWith(1, {
      taskId: TASK_ID,
      requestId: 'req_install',
      outcome: 'approved',
      decidedBy: ACCOUNT_NAME,
    })
    expect(decide).toHaveBeenNthCalledWith(2, {
      taskId: TASK_ID,
      requestId: 'req_test',
      outcome: 'approved',
      decidedBy: ACCOUNT_NAME,
    })
  })

  it('rejects one ask without touching the other', async () => {
    const listApprovals = vi.fn(onlyIn('task', bundleRows()))
    const decide = vi.fn(async () => approval({ status: 'rejected' as const }))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    await screen.findByText('Nothing is waiting')
    openTab('Bundle')
    fireEvent.click(await screen.findByRole('button', { name: 'Reject npm test from this bundle' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith({
        taskId: TASK_ID,
        requestId: 'req_test',
        outcome: 'rejected',
        decidedBy: ACCOUNT_NAME,
      })
    })
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('says how many asks a failed bundle approval could not save', async () => {
    const listApprovals = vi.fn(onlyIn('task', bundleRows()))
    const decide = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ listApprovals, decide }))

    await screen.findByText('Nothing is waiting')
    openTab('Bundle')
    fireEvent.click(await screen.findByRole('button', { name: 'Approve all 2 visible asks' }))

    expect(
      await screen.findByText(
        'Saved 0 of 2 asks. The rest are still open; decide them one by one.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve npm install from this bundle' })).toBeInTheDocument()
  })

  it('reports when the bundle could not be read and shows no leftover asks', async () => {
    const listApprovals = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ listApprovals }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Bundle')

    expect(await screen.findByText('No pre-flight bundle')).toBeInTheDocument()
    expect(screen.queryByText('npm install')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Approve all/ })).not.toBeInTheDocument()
  })
})
