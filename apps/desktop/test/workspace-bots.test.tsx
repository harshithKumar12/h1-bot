import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

async function openBotDialog(name: 'New bot' | RegExp): Promise<HTMLElement> {
  if (name === 'New bot') {
    fireEvent.click(screen.getByRole('button', { name: 'New bot' }))
  } else {
    fireEvent.click(screen.getByRole('button', { name }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit bot' }))
  }
  return screen.getByRole('dialog')
}

describe('bot management (G1)', () => {
  it('creates a bot and selects it', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = await openBotDialog('New bot')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Nova' } })
    fireEvent.change(within(dialog).getByLabelText('Workspace folder'), {
      target: { value: 'C:\\Users\\preview\\Projects\\nova' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bot' }))

    expect(await screen.findByText('Bot created')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Nova\./ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Nova' })).toBeInTheDocument()
    expect(screen.getByText('No messages yet. Give this bot a goal in the composer.')).toBeInTheDocument()
  })

  it('validates the name and workspace before creating', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = await openBotDialog('New bot')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bot' }))

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Give the bot a name.')
    expect(screen.queryByText('Bot created')).not.toBeInTheDocument()
  })

  it('edits a bot from its row menu', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = await openBotDialog(/More actions for Build bot/)
    const name = within(dialog).getByLabelText('Name')
    expect(name).toHaveValue('Build bot')

    fireEvent.change(name, { target: { value: 'Build Prime' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Bot updated')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Build Prime\./ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Build Prime' })).toBeInTheDocument()
  })

  it('deletes a bot after confirmation', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Build bot' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete bot' }))

    const dialog = screen.getByRole('dialog', { name: 'Delete Build bot?' })
    expect(within(dialog).getByText(/Task history stored by the local runtime is not deleted/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete bot' }))

    expect(await screen.findByText('Bot deleted')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Build bot\./ })).not.toBeInTheDocument()
  })

  it('explains the bot limit instead of silently failing', async () => {
    const openExternal = vi.fn()
    const deps = await makeDeps({
      entitlement: { botLimit: 4, botsUsed: 4 },
      openExternal,
    })
    renderWorkspace(deps)

    // The control stays enabled so the dialog can explain the limit.
    const newBot = screen.getByRole('button', { name: 'New bot' })
    expect(newBot).toBeEnabled()
    fireEvent.click(newBot)

    const dialog = screen.getByRole('dialog', { name: 'New bot' })
    expect(within(dialog).getByText(/You have used all 4 bots on this plan/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Create bot' })).toBeDisabled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Manage plan' }))
    expect(openExternal).toHaveBeenCalledTimes(1)
  })
})

describe('tasks and standing instructions (G2)', () => {
  it('saves standing instructions and sends them with a new task', async () => {
    const deps = await makeDeps()
    const createTask = vi.spyOn(deps.runtime, 'createTask')
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: /^Notes bot\./ }))
    fireEvent.click(screen.getByRole('button', { name: 'Bot actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit bot' }))

    const dialog = screen.getByRole('dialog', { name: 'Edit Notes bot' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Standing instructions/ }), {
      target: { value: 'Always cite the run id.' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Bot updated')).toBeInTheDocument()
    expect(screen.getByText('Standing instructions')).toBeInTheDocument()
    expect(screen.getByText('Always cite the run id.')).toBeInTheDocument()

    const thread = screen.getByRole('region', { name: 'Conversation with Notes bot' })
    fireEvent.change(within(thread).getByRole('textbox', { name: 'Message Notes bot' }), {
      target: { value: 'Summarise the week' },
    })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))

    await waitFor(() => {
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          botId: 'bot_notes',
          goal: 'Summarise the week',
          instructions: 'Always cite the run id.',
          workspaceDir: 'C:\\Users\\preview\\Projects\\notes',
        }),
      )
    })

    expect(await within(thread).findByText('Summarise the week')).toBeInTheDocument()
  })

  it('starts a task from the New task dialog', async () => {
    const deps = await makeDeps()
    const createTask = vi.spyOn(deps.runtime, 'createTask')
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: /^Notes bot\./ }))
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })

    const dialog = screen.getByRole('dialog', { name: 'New task' })
    fireEvent.change(within(dialog).getByLabelText('Goal'), {
      target: { value: 'Draft the weekly summary' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start task' }))

    expect(await screen.findByText('Task started')).toBeInTheDocument()
    await waitFor(() => {
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({ botId: 'bot_notes', goal: 'Draft the weekly summary' }),
      )
    })
    expect(
      await within(screen.getByRole('region', { name: 'Conversation with Notes bot' })).findAllByText(
        'Draft the weekly summary',
      ),
    ).not.toHaveLength(0)
  })
})
