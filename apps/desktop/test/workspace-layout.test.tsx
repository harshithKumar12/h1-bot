import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

describe('workspace layout (D1)', () => {
  it('renders the top bar and the three panes', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(document.querySelector('[data-region="topbar"]')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Ledger' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Live view and routines' })).toBeInTheDocument()
  })

  it('falls back to a labelled thread region when there are no bots', async () => {
    const deps = await makeDeps({ includeBots: false })
    renderWorkspace(deps)

    expect(screen.getByRole('region', { name: 'Workspace' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Create your first bot' })).toBeInTheDocument()
    expect(screen.getByText('No bots yet. Create your first bot.')).toBeInTheDocument()
  })
})

describe('bot list (D2)', () => {
  it('shows avatars, last activity, relative time and unread state', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const ledger = screen.getByRole('button', { name: /^Ledger\./ })
    expect(ledger).toHaveAccessibleName(/Wants to run npm install/)
    expect(ledger).toHaveAccessibleName(/4m ago/)
    expect(ledger).toHaveAccessibleName(/1 unread/)

    // State travels with an accessible label, not colour alone.
    expect(screen.getByRole('img', { name: 'Ledger, has unread activity' })).toBeInTheDocument()
  })

  it('filters bots by name, activity and workspace path', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const search = screen.getByRole('searchbox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value: 'pricing' } })

    expect(screen.queryByRole('button', { name: /^Ledger\./ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Scout\./ })).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'nothing-matches' } })
    expect(screen.getByText('No bots match your search.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByRole('button', { name: /^Ledger\./ })).toBeInTheDocument()
  })

  it('groups bots as Needs you, Running and Idle', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const botsPane = screen.getByRole('complementary', { name: 'Bots' })
    const needs = within(botsPane).getByRole('region', { name: /Needs you/ })
    const running = within(botsPane).getByRole('region', { name: /Running/ })
    const idle = within(botsPane).getByRole('region', { name: /Idle/ })

    expect(within(needs).getByRole('button', { name: /^Ledger\./ })).toBeInTheDocument()
    expect(within(running).getByRole('button', { name: /^Scout\./ })).toBeInTheDocument()
    expect(within(idle).getByRole('button', { name: /^Atlas\./ })).toBeInTheDocument()
    expect(within(idle).getByRole('button', { name: /^Iris\./ })).toBeInTheDocument()
  })

  it('clears unread when a bot is selected', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const botsPane = screen.getByRole('complementary', { name: 'Bots' })
    fireEvent.click(screen.getByRole('button', { name: /^Ledger\./ }))

    expect(within(botsPane).queryByRole('img', { name: 'Ledger, has unread activity' })).not.toBeInTheDocument()
    expect(within(botsPane).getByRole('img', { name: 'Ledger' })).toBeInTheDocument()
  })
})

describe('thread (D3)', () => {
  it('shows the conversation, attachments and composer', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: /^Iris\./ }))

    const thread = screen.getByRole('region', { name: 'Conversation with Iris' })
    expect(within(thread).getByText("Summarise last week's builds.")).toBeInTheDocument()
    expect(within(thread).getByText('build-log.txt')).toBeInTheDocument()
    expect(within(thread).getByLabelText('Attachments')).toBeInTheDocument()
    expect(within(thread).getByRole('textbox', { name: 'Message Iris' })).toBeInTheDocument()
  })

  it('keeps the thread empty state honest for a new bot', async () => {
    const deps = await makeDeps({ includeBots: false })
    const { onSignOut } = renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Create a bot' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Newcomer' } })
    fireEvent.change(within(dialog).getByLabelText('Workspace folder'), {
      target: { value: 'C:\\Users\\ada\\Projects\\newcomer' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bot' }))

    expect(screen.getByText('No messages yet. Give this bot a goal in the composer.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Newcomer' })).toBeInTheDocument()
    expect(onSignOut).not.toHaveBeenCalled()
  })
})

describe('side panel (D4)', () => {
  it('shows the live view of the selected bot', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Live view and routines' })
    expect(await within(side).findByRole('heading', { name: 'Live view' })).toBeInTheDocument()
    expect(within(side).getByText('Install the updated dependencies and fix whatever breaks.')).toBeInTheDocument()
    expect(within(side).getByText('1 of 4 steps')).toBeInTheDocument()
    expect(within(side).getByRole('progressbar', { name: 'Task progress' })).toBeInTheDocument()
    expect(within(side).getByText('Attempt')).toBeInTheDocument()
    expect(within(side).getByText('1 of 3')).toBeInTheDocument()
  })

  it('lists scheduled and paused routines and toggles them', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Live view and routines' })
    expect(within(side).getByText('Morning inbox sweep')).toBeInTheDocument()
    expect(within(side).getByText('1 scheduled · 0 paused')).toBeInTheDocument()

    fireEvent.click(within(side).getByRole('button', { name: 'Pause Morning inbox sweep' }))

    expect(await screen.findByText('Routine paused')).toBeInTheDocument()
    expect(within(side).getByText('0 scheduled · 1 paused')).toBeInTheDocument()
    expect(within(side).getByRole('button', { name: 'Resume Morning inbox sweep' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Atlas\./ }))
    expect(within(side).getByRole('button', { name: 'Resume Weekly report audit' })).toBeInTheDocument()
  })

  it('explains that routines need a paid plan', async () => {
    const deps = await makeDeps({ entitlement: { features: { automation: false, integrations: false } } })
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Live view and routines' })
    expect(within(side).getByText(/Routines need a paid plan/)).toBeInTheDocument()
    expect(within(side).getByRole('button', { name: /Manage plan/ })).toBeInTheDocument()
  })
})
