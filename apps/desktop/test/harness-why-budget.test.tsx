import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  HOUR,
  PARTIAL_ERROR,
  budgetView,
  decision,
  stubHarness,
  whyView,
} from './harness-fixtures'
import { NOW } from './helpers'
import { openTab, renderHarnessPanel } from './harness-render'

describe('harness why-auto-approved', () => {
  it('says when the task has no policy decisions', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    openTab('Why')

    expect(await screen.findByText('No policy decisions yet')).toBeInTheDocument()
    expect(screen.queryByText(/workspace\.read/)).not.toBeInTheDocument()
  })

  it('renders the recorded call, its reason and the audit rows', async () => {
    const whyAutoApproved = vi.fn(async () => whyView())
    renderHarnessPanel(stubHarness({ whyAutoApproved }))

    await screen.findByText('Nothing is waiting')
    openTab('Why')

    expect(await screen.findByRole('heading', { name: 'Recorded tool calls' })).toBeInTheDocument()
    expect(screen.getByText('hash-read-1')).toBeInTheDocument()
    expect(screen.getByText('Reads inside the workspace never ask.')).toBeInTheDocument()
    expect(screen.getByText('policy.decision')).toBeInTheDocument()
    expect(screen.getAllByText('Allowed automatically')).toHaveLength(2)
  })

  it('switches the verdict when another recorded call is picked', async () => {
    const whyAutoApproved = vi.fn(async () =>
      whyView({
        decisions: [
          decision(),
          decision({
            at: NOW - 3 * 60_000,
            tool: 'npm install',
            argsHash: 'hash-install-2',
            tier: 'tier2',
            decision: 'ask',
            autoApproved: false,
            reason: 'Package installs run scripts from the package.',
          }),
        ],
      }),
    )
    renderHarnessPanel(stubHarness({ whyAutoApproved }))

    await screen.findByText('Nothing is waiting')
    openTab('Why')

    expect(await screen.findByText('Reads inside the workspace never ask.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /npm install/ }))

    expect(
      await screen.findByText('Package installs run scripts from the package.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Reads inside the workspace never ask.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /npm install/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('hash-install-2')).toBeInTheDocument()
  })

  it('reports when the decisions could not be read', async () => {
    const whyAutoApproved = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ whyAutoApproved }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Why')

    expect(await screen.findByText('No policy decisions yet')).toBeInTheDocument()
    expect(screen.queryByText('policy.decision')).not.toBeInTheDocument()
    expect(screen.queryByText('hash-read-1')).not.toBeInTheDocument()
  })
})

describe('harness budget meter', () => {
  it('asks for a task instead of inventing counters', async () => {
    renderHarnessPanel(stubHarness(), { taskId: undefined })

    await screen.findByText('Nothing is waiting')
    openTab('Budget')

    expect(await screen.findByText('No task selected')).toBeInTheDocument()
    expect(screen.queryByText('Within limits')).not.toBeInTheDocument()
  })

  it('renders the usage and limits the runtime returned', async () => {
    const budget = vi.fn(async () => budgetView())
    renderHarnessPanel(stubHarness({ budget }))

    await screen.findByText('Nothing is waiting')
    openTab('Budget')

    expect(await screen.findByText('Within limits')).toBeInTheDocument()
    expect(screen.getByText('42,000')).toBeInTheDocument()
    expect(screen.getByText('of 100,000')).toBeInTheDocument()
    expect(screen.getByText('$0.42')).toBeInTheDocument()
    expect(screen.getByText('of $2.00')).toBeInTheDocument()
    expect(screen.getByText('15m')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Tokens used' })).toHaveAttribute(
      'aria-valuenow',
      '42',
    )
  })

  it('says the task is stopped once a limit is reached', async () => {
    const budget = vi.fn(async () =>
      budgetView({
        usage: { tokens: 100_000, costUsd: 0.5, wallClockMs: 10 * 60_000, toolCalls: 4 },
        limits: { maxTokens: 100_000, maxCostUsd: 2, maxWallClockMs: HOUR, maxToolCalls: 20 },
      }),
    )
    renderHarnessPanel(stubHarness({ budget }))

    await screen.findByText('Nothing is waiting')
    openTab('Budget')

    expect(await screen.findByText('Exhausted')).toBeInTheDocument()
    expect(screen.getByText('Budget exhausted — the task is stopped')).toBeInTheDocument()
    expect(screen.getByText('Limit reached. The next step will not run.')).toBeInTheDocument()
  })

  it('reports when the budget could not be read', async () => {
    const budget = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ budget }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Budget')

    expect(await screen.findByText('No budget recorded')).toBeInTheDocument()
    expect(screen.queryByText('Within limits')).not.toBeInTheDocument()
    expect(screen.queryByText('42,000')).not.toBeInTheDocument()
  })
})
