import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

function openPanel(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
  return screen.getByRole('complementary', { name: 'Work panel' })
}

beforeEach(() => {
  // The work panel remembers its last tab; keep each test on the default.
  window.localStorage.clear()
})

describe('workspace layout (D1)', () => {
  it('renders the rail and thread with no top bar and no open work panel', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(document.querySelector('[data-region="topbar"]')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Build bot' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Work panel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show work panel' })).toHaveAttribute('aria-pressed', 'false')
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

    const build = screen.getByRole('button', { name: /^Build bot\./ })
    expect(build).toHaveAccessibleName(/Needs approval/)
    expect(build).toHaveAccessibleName(/4m ago/)
    expect(build).toHaveAccessibleName(/1 unread/)

    // State travels with an accessible label, not colour alone.
    expect(screen.getByRole('img', { name: 'Build bot, has unread activity' })).toBeInTheDocument()
  })

  it('filters bots by name, activity and workspace path', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const search = screen.getByRole('searchbox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value: 'pricing' } })

    expect(screen.queryByRole('button', { name: /^Build bot\./ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Research bot\./ })).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'nothing-matches' } })
    expect(screen.getByText('No bots match your search.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByRole('button', { name: /^Build bot\./ })).toBeInTheDocument()
  })

  it('sorts bots by latest activity instead of grouping them', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const botsPane = screen.getByRole('complementary', { name: 'Bots' })
    const rows = within(botsPane)
      .getAllByRole('button', { name: / bot\./ })
      .map((row) => row.getAttribute('aria-label')?.split('.')[0])

    expect(rows).toEqual(['Research bot', 'Build bot', 'Report bot', 'Notes bot'])
  })

  it('clears unread when a bot is selected', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const botsPane = screen.getByRole('complementary', { name: 'Bots' })
    fireEvent.click(screen.getByRole('button', { name: /^Build bot\./ }))

    expect(within(botsPane).queryByRole('img', { name: 'Build bot, has unread activity' })).not.toBeInTheDocument()
    expect(within(botsPane).getByRole('img', { name: 'Build bot' })).toBeInTheDocument()
  })

  it('shows the approval count on the bot row', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(screen.getByRole('button', { name: /^Build bot\./ })).toHaveAccessibleName(/1 approval needed/)
  })
})

describe('thread (D3)', () => {
  it('shows the conversation, attachments and composer', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: /^Notes bot\./ }))

    const thread = screen.getByRole('region', { name: 'Conversation with Notes bot' })
    expect(within(thread).getByText("Summarise last week's builds.")).toBeInTheDocument()
    expect(within(thread).getByText('build-log.txt')).toBeInTheDocument()
    expect(within(thread).getByLabelText('Attachments')).toBeInTheDocument()
    expect(within(thread).getByRole('textbox', { name: 'Message Notes bot' })).toBeInTheDocument()
  })

  it('shows the task card for the selected bot inside the thread', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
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
      target: { value: 'C:\\Users\\preview\\Projects\\newcomer' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create bot' }))

    expect(screen.getByText('No messages yet. Give this bot a goal in the composer.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Conversation with Newcomer' })).toBeInTheDocument()
    expect(onSignOut).not.toHaveBeenCalled()
  })
})

describe('work panel (D4)', () => {
  it('opens on Automation with schedule cards and honest sections', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const panel = openPanel()
    expect(within(panel).getByRole('tab', { name: 'Automation' })).toHaveAttribute('aria-selected', 'true')
    expect(within(panel).getByText('Morning build sweep')).toBeInTheDocument()
    expect(within(panel).getByRole('heading', { name: 'Scheduled' })).toBeInTheDocument()
    expect(within(panel).getByText('The local runtime does not report triggers yet.')).toBeInTheDocument()
  })

  it('renders real tool output in the Terminal tab', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Terminal' }))

    expect(within(panel).getByText(/Read package\.json/)).toBeInTheDocument()
    expect(within(panel).getByText(/0\.4s/)).toBeInTheDocument()
    expect(within(panel).getByText(/"react": "19.3.1"/)).toBeInTheDocument()
  })

  it('explains the missing Browser and Review routes instead of inventing data', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Browser' }))
    expect(within(panel).getByText('Browser control is not wired')).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('tab', { name: 'Review' }))
    expect(within(panel).getByText('No changes to review')).toBeInTheDocument()
    expect(within(panel).getByText(/does not report diffs yet/)).toBeInTheDocument()
  })

  it('lists scheduled and paused routines and toggles them', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const panel = openPanel()

    expect(within(panel).getByText('Morning build sweep')).toBeInTheDocument()
    expect(within(panel).getByRole('heading', { name: 'Scheduled' })).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Pause Morning build sweep' }))

    expect(await screen.findByText('Routine paused')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Resume Morning build sweep' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Report bot\./ }))
    expect(within(panel).getByRole('button', { name: 'Resume Weekly report audit' })).toBeInTheDocument()
  })

  it('explains that automation needs a paid plan', async () => {
    const deps = await makeDeps({ entitlement: { features: { automation: false, integrations: false } } })
    renderWorkspace(deps)

    const panel = openPanel()

    expect(within(panel).getByText(/Automation needs a paid plan/)).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /Manage plan/ })).toBeInTheDocument()
  })

  it('moves between tabs with the arrow keys', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const panel = openPanel()
    fireEvent.keyDown(within(panel).getByRole('tablist'), { key: 'ArrowRight' })

    expect(within(panel).getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true')
  })
})
