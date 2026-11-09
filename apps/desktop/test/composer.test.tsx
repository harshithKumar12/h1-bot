import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'
import { previewEntitlement } from '../src/renderer/data/mock-workspace'

describe('composer (D3)', () => {
  it('sends a message, appends it to the thread and clears the input', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    const input = within(thread).getByRole('textbox', { name: 'Message Build bot' })
    const send = within(thread).getByRole('button', { name: 'Send' })

    expect(send).toBeDisabled()
    fireEvent.change(input, { target: { value: 'Run the tests too' } })
    expect(send).toBeEnabled()
    fireEvent.click(send)

    expect(await within(thread).findByText('Run the tests too')).toBeInTheDocument()
    expect(input).toHaveValue('')
    expect(send).toBeDisabled()
  })

  it('sends with Ctrl+Enter', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    const input = within(thread).getByRole('textbox', { name: 'Message Build bot' })

    fireEvent.change(input, { target: { value: 'Check the lockfile' } })
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })

    expect(await within(thread).findByText('Check the lockfile')).toBeInTheDocument()
  })

  it('lists attachments added from the file picker and removes them', async () => {
    const deps = await makeDeps()
    const { container } = renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    const fileInput = container.querySelector<HTMLInputElement>('.composer input[type="file"]')
    expect(fileInput).not.toBeNull()

    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } })

    expect(within(thread).getByText('notes.txt')).toBeInTheDocument()
    expect(within(thread).getByText('5 B')).toBeInTheDocument()

    fireEvent.click(within(thread).getByRole('button', { name: 'Remove notes.txt' }))
    expect(within(thread).queryByText('notes.txt')).not.toBeInTheDocument()
  })

  it('replaces the composer with the read-only notice when the plan has ended', async () => {
    const now = 1_700_000_000_000
    const deps = await makeDeps({
      entitlement: previewEntitlement('trial-ended', now),
    })
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })

    expect(within(thread).queryByRole('textbox', { name: 'Message Build bot' })).not.toBeInTheDocument()
    expect(within(thread).getByText('This bot is read-only on your current plan')).toBeInTheDocument()
    expect(within(thread).getByRole('button', { name: 'Upgrade' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Build bot\./ })).toHaveAccessibleName(
      /Read-only on your current plan/,
    )
  })
})
