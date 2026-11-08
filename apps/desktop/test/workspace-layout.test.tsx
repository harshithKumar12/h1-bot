import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

describe('workspace layout (D1)', () => {
  it('renders the three panes with no top bar', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(document.querySelector('[data-region="topbar"]')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Ledger' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Bot tools' })).toBeInTheDocument()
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

  it('shows the approval count on the bot row', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const botsPane = screen.getByRole('complementary', { name: 'Bots' })
    expect(within(botsPane).getByLabelText('1 approval needed')).toBeInTheDocument()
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

  it('shows the task strip for the selected bot inside the thread', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Ledger' })
    expect(await within(thread).findByText('1 of 4 steps')).toBeInTheDocument()
    expect(within(thread).getAllByText('Waiting for approval').length).toBeGreaterThan(0)
    expect(within(thread).getByText('Review package.json')).toBeInTheDocument()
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

describe('bot tools pane (D4)', () => {
  it('starts on Browser with an honest empty state', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    expect(within(side).getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true')
    expect(within(side).getByText('No browser session yet')).toBeInTheDocument()
  })

  it('renders real tool output in the Terminal tab', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    fireEvent.click(within(side).getByRole('tab', { name: 'Terminal' }))

    expect(within(side).getByText(/Read package\.json/)).toBeInTheDocument()
    expect(within(side).getByText(/0\.4s/)).toBeInTheDocument()
    expect(within(side).getByText(/"react": "19.3.1"/)).toBeInTheDocument()
  })

  it('explains the missing Files and Integrations routes instead of inventing data', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    fireEvent.click(within(side).getByRole('tab', { name: 'Files' }))
    expect(within(side).getByText('Workspace files are not available yet')).toBeInTheDocument()
    expect(within(side).getByText('C:\\Users\\ada\\Projects\\acme-site')).toBeInTheDocument()

    fireEvent.click(within(side).getByRole('tab', { name: 'Integrations' }))
    expect(within(side).getByText('No integrations configured')).toBeInTheDocument()
  })

  it('lists scheduled and paused routines and toggles them', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    fireEvent.click(within(side).getByRole('tab', { name: 'Routines' }))

    expect(within(side).getByText('Morning inbox sweep')).toBeInTheDocument()
    expect(within(side).getByRole('heading', { name: 'Scheduled' })).toBeInTheDocument()

    fireEvent.click(within(side).getByRole('button', { name: 'Pause Morning inbox sweep' }))

    expect(await screen.findByText('Routine paused')).toBeInTheDocument()
    expect(within(side).getByRole('button', { name: 'Resume Morning inbox sweep' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Atlas\./ }))
    expect(within(side).getByRole('button', { name: 'Resume Weekly report audit' })).toBeInTheDocument()
  })

  it('explains that routines need a paid plan', async () => {
    const deps = await makeDeps({ entitlement: { features: { automation: false, integrations: false } } })
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    fireEvent.click(within(side).getByRole('tab', { name: 'Routines' }))

    expect(within(side).getByText(/Routines need a paid plan/)).toBeInTheDocument()
    expect(within(side).getByRole('button', { name: /Manage plan/ })).toBeInTheDocument()
  })

  it('moves between tabs with the arrow keys', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const side = screen.getByRole('complementary', { name: 'Bot tools' })
    fireEvent.keyDown(within(side).getByRole('tablist'), { key: 'ArrowRight' })

    expect(within(side).getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
  })
})
