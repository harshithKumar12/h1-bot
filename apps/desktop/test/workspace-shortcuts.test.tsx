import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

function press(key: string, options: KeyboardEventInit = {}): void {
  fireEvent.keyDown(window, { key, ...options })
}

describe('keyboard shortcuts (D6–D10)', () => {
  it('Ctrl+K focuses the bot search field', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('k', { ctrlKey: true })

    expect(screen.getByRole('searchbox', { name: 'Search bots' })).toHaveFocus()
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })

  it('Ctrl+Shift+P opens the command palette and searches bots', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('p', { ctrlKey: true, shiftKey: true })

    const palette = screen.getByRole('dialog', { name: 'Command palette' })
    expect(within(palette).getByRole('textbox', { name: 'Search bots and commands' })).toHaveFocus()
    expect(within(palette).getByText('New task')).toBeInTheDocument()
    expect(within(palette).getByText('Open Build bot')).toBeInTheDocument()

    const search = within(palette).getByRole('textbox', { name: 'Search bots and commands' })
    fireEvent.change(search, { target: { value: 'research' } })
    expect(within(palette).queryByText('Open Build bot')).not.toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Research bot' })).toBeInTheDocument()
  })

  it('Ctrl+Shift+P toggles the palette closed again', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('p', { ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()

    press('p', { ctrlKey: true, shiftKey: true })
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

  it('F6 and Shift+F6 move focus through the available regions', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const bots = screen.getByRole('complementary', { name: 'Bots' })
    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })

    press('F6')
    expect(bots).toHaveFocus()
    press('F6')
    expect(thread).toHaveFocus()
    press('F6')
    expect(bots).toHaveFocus()

    // The closed panel is not a focus stop.
    press('j', { ctrlKey: true })
    const panel = screen.getByRole('complementary', { name: 'Work panel' })

    press('F6')
    expect(thread).toHaveFocus()
    press('F6')
    expect(panel).toHaveFocus()
    press('F6')
    expect(bots).toHaveFocus()

    press('F6', { shiftKey: true })
    expect(panel).toHaveFocus()
    press('F6', { shiftKey: true })
    expect(thread).toHaveFocus()
  })

  it('Esc closes the palette and any dialog', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('p', { ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()

    press('Escape')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    press(',', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()

    press('Escape')
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument()
  })
})
