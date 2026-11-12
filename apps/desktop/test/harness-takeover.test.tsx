import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { HarnessTakeOverLease } from '../src/renderer/data/harness'
import {
  ACCOUNT_NAME,
  HOUR,
  PARTIAL_ERROR,
  TASK_ID,
  stubHarness,
} from './harness-fixtures'
import { NOW } from './helpers'
import { openTab, renderHarnessPanel } from './harness-render'

function lease(holder: string): HarnessTakeOverLease {
  return {
    taskId: TASK_ID,
    holder,
    acquiredAt: NOW - 5 * 60_000,
    expiresAt: NOW + HOUR,
  }
}

describe('harness take-over', () => {
  it('says the workspace is free when no one holds it', async () => {
    renderHarnessPanel(stubHarness())

    await screen.findByText('Nothing is waiting')
    openTab('Take over')

    expect(await screen.findByText('Free')).toBeInTheDocument()
    expect(screen.getByText('No one holds this workspace')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Take over workspace' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End take-over' })).not.toBeInTheDocument()
  })

  it('shows a hold that belongs to this person', async () => {
    const takeOver = vi.fn(async () => lease(ACCOUNT_NAME))
    renderHarnessPanel(stubHarness({ takeOver }))

    await screen.findByText('Nothing is waiting')
    openTab('Take over')

    expect(await screen.findByText('You hold it')).toBeInTheDocument()
    expect(screen.getByText('Preview user holds this workspace')).toBeInTheDocument()
    expect(screen.getByText('The hold ends in 1h.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End take-over' })).toBeInTheDocument()
  })

  it('will not offer a release for a hold by someone else', async () => {
    const takeOver = vi.fn(async () => lease('Other person'))
    renderHarnessPanel(stubHarness({ takeOver }))

    await screen.findByText('Nothing is waiting')
    openTab('Take over')

    expect(await screen.findByText('Held by someone else')).toBeInTheDocument()
    expect(
      screen.getByText('Only Other person can release this hold, or it ends when it expires.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Take over workspace' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End take-over' })).not.toBeInTheDocument()
  })

  it('begins and ends the hold with the signed-in person', async () => {
    let current: HarnessTakeOverLease | null = null
    const takeOver = vi.fn(async () => current)
    const beginTakeOver = vi.fn(async (input: { taskId: string; by: string }) => {
      current = {
        taskId: input.taskId,
        holder: input.by,
        acquiredAt: NOW,
        expiresAt: NOW + HOUR,
      }
      return {
        decision: { granted: true as const, lease: current },
        task: { id: input.taskId, state: 'paused' },
      }
    })
    const endTakeOver = vi.fn(async (input: { taskId: string }) => {
      current = null
      return { taskId: input.taskId, released: true }
    })
    renderHarnessPanel(stubHarness({ takeOver, beginTakeOver, endTakeOver }))

    await screen.findByText('Nothing is waiting')
    openTab('Take over')
    fireEvent.click(await screen.findByRole('button', { name: 'Take over workspace' }))

    await waitFor(() => {
      expect(beginTakeOver).toHaveBeenCalledWith({ taskId: TASK_ID, by: ACCOUNT_NAME })
    })
    expect(await screen.findByText('You hold it')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'End take-over' }))

    await waitFor(() => {
      expect(endTakeOver).toHaveBeenCalledWith({ taskId: TASK_ID, by: ACCOUNT_NAME })
    })
    expect(await screen.findByText('No one holds this workspace')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Take over workspace' })).toBeInTheDocument()
  })

  it('explains a failed take-over and stays free', async () => {
    const beginTakeOver = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ beginTakeOver }))

    await screen.findByText('Nothing is waiting')
    openTab('Take over')
    fireEvent.click(await screen.findByRole('button', { name: 'Take over workspace' }))

    expect(await screen.findByText('Could not take over the workspace.')).toBeInTheDocument()
    expect(screen.getByText('No one holds this workspace')).toBeInTheDocument()
  })

  it('reports when the hold could not be read', async () => {
    const takeOver = vi.fn(() => Promise.reject(new Error('route down')))
    renderHarnessPanel(stubHarness({ takeOver }))

    await screen.findByText(PARTIAL_ERROR)
    openTab('Take over')

    expect(await screen.findByText('Free')).toBeInTheDocument()
    expect(screen.queryByText('You hold it')).not.toBeInTheDocument()
    expect(screen.queryByText('Preview user holds this workspace')).not.toBeInTheDocument()
  })
})
