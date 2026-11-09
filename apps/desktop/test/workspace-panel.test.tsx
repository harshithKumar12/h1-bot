import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeDeps, renderWorkspace } from './helpers'

function press(key: string, options: KeyboardEventInit = {}): void {
  fireEvent.keyDown(window, { key, ...options })
}

describe('work panel closed by default (design-desktop §6)', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('does not render the panel until the toggle is used', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(screen.queryByRole('complementary', { name: 'Work panel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show work panel' })).toBeInTheDocument()
  })

  it('opens and closes from the thread header button', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
    const panel = screen.getByRole('complementary', { name: 'Work panel' })
    expect(within(panel).getByRole('tab', { name: 'Automation' })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Hide work panel' }))
    expect(screen.queryByRole('complementary', { name: 'Work panel' })).not.toBeInTheDocument()
  })

  it('toggles with Ctrl+J', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('j', { ctrlKey: true })
    expect(screen.getByRole('complementary', { name: 'Work panel' })).toBeInTheDocument()

    press('j', { ctrlKey: true })
    expect(screen.queryByRole('complementary', { name: 'Work panel' })).not.toBeInTheDocument()
  })

  it('leaves the panel open on Escape and returns focus to the composer', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    press('j', { ctrlKey: true })
    press('Escape')

    expect(screen.getByRole('complementary', { name: 'Work panel' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message Build bot' })).toHaveFocus()
  })

  it('shows a green dot on the closed toggle when the selected bot has tool activity', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(screen.getByRole('img', { name: 'Tool activity' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
    expect(screen.queryByRole('img', { name: 'Tool activity' })).not.toBeInTheDocument()
  })
})

describe('work panel tabs (design-desktop §6)', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('shows exactly four tabs in the specified order', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)
    press('j', { ctrlKey: true })

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Automation', 'Browser', 'Review', 'Terminal'])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('remembers the last tab used', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)
    press('j', { ctrlKey: true })

    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }))
    expect(window.localStorage.getItem('h1bot.workPanel.tab')).toBe('terminal')

    fireEvent.click(screen.getByRole('button', { name: 'Hide work panel' }))
    press('j', { ctrlKey: true })

    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Read package.json')).toBeInTheDocument()
  })

  it('shows an honest empty state when no bot is selected', async () => {
    const deps = await makeDeps({ includeBots: false })
    renderWorkspace(deps)
    press('j', { ctrlKey: true })

    const panel = screen.getByRole('complementary', { name: 'Work panel' })
    expect(within(panel).getByText('No bot selected')).toBeInTheDocument()
    expect(within(panel).getByText(/Select a bot to see its automation/)).toBeInTheDocument()
  })
})

describe('content rules (design-desktop §1.4, §10)', () => {
  it('never renders a model brand or company in the workspace', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)
    press('j', { ctrlKey: true })

    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/\b(gpt|claude|gemini|llama|mistral|sonnet|opus|haiku|anthropic)\b/i)
    expect(text).not.toMatch(/openai/i)
    expect(text).not.toMatch(/\bH1BOT\b|\bDev\b/)
  })
})
