import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

function press(key: string, options: KeyboardEventInit = {}): void {
  fireEvent.keyDown(window, { key, ...options })
}

describe('keyboard shortcuts (D6–D10)', () => {
  it('Ctrl+K opens the command palette and searches bots', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('k', { ctrlKey: true })

    const palette = screen.getByRole('dialog', { name: 'Command palette' })
    expect(within(palette).getByRole('textbox', { name: 'Search bots and commands' })).toHaveFocus()
    expect(within(palette).getByText('New task')).toBeInTheDocument()
    expect(within(palette).getByText('Open Ledger')).toBeInTheDocument()

    const search = within(palette).getByRole('textbox', { name: 'Search bots and commands' })
    fireEvent.change(search, { target: { value: 'scout' } })
    expect(within(palette).queryByText('Open Ledger')).not.toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Scout' })).toBeInTheDocument()
  })

  it('Ctrl+K toggles the palette closed again', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('k', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()

    press('k', { ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })

  it('Ctrl+N opens a new task for the existing bots', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('n', { ctrlKey: true })

    const dialog = screen.getByRole('dialog', { name: 'New task' })
    expect(within(dialog).getByLabelText('Goal')).toHaveFocus()
    expect(within(dialog).getByRole('button', { name: 'Start task' })).toBeDisabled()
  })

  it('Ctrl+N asks for a bot first when none exist', async () => {
    const deps = await makeDeps({ includeBots: false })
    renderWorkspace(deps)

    press('n', { ctrlKey: true })

    expect(screen.getByRole('dialog', { name: 'New bot' })).toBeInTheDocument()
  })

  it('Ctrl+, opens Settings', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press(',', { ctrlKey: true })

    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
  })

  it('F6 and Shift+F6 move focus through the four regions', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const topbar = document.querySelector<HTMLElement>('[data-region="topbar"]')
    const bots = screen.getByRole('complementary', { name: 'Bots' })
    const thread = screen.getByRole('region', { name: 'Conversation with Ledger' })
    const side = screen.getByRole('complementary', { name: 'Live view and routines' })

    press('F6')
    expect(topbar).toHaveFocus()
    press('F6')
    expect(bots).toHaveFocus()
    press('F6')
    expect(thread).toHaveFocus()
    press('F6')
    expect(side).toHaveFocus()
    press('F6')
    expect(topbar).toHaveFocus()

    press('F6', { shiftKey: true })
    expect(side).toHaveFocus()
    press('F6', { shiftKey: true })
    expect(thread).toHaveFocus()
  })

  it('Esc closes the palette and any dialog', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('k', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()

    press('Escape')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    press(',', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()

    press('Escape')
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument()
  })
})
