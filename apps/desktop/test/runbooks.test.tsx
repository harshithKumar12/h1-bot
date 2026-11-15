import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunbookSection } from '../src/renderer/components/runbooks/RunbookSection'
import { MOCK_RUNBOOKS } from '../src/renderer/data/runbook-catalog.mock'
import {
  DESKTOP_FEATURE_FLAGS,
  flagOverridesFromEnv,
  isFeatureEnabled,
} from '../src/renderer/dev/feature-flags'
import { makeDeps, renderWorkspace } from './helpers'

const FLAG = DESKTOP_FEATURE_FLAGS.runbookCatalog

function renderSection(): void {
  render(<RunbookSection enabled />)
}

function enableRunbooks(): void {
  vi.stubEnv('VITE_RUNBOOK_CATALOG', '1')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('runbook section flag (DESIGN(2).md)', () => {
  it('defaults off and only turns on from an explicit override', () => {
    expect(isFeatureEnabled(FLAG)).toBe(false)
    expect(isFeatureEnabled(FLAG, { [FLAG]: true })).toBe(true)
    expect(flagOverridesFromEnv({})).toEqual({})
    expect(flagOverridesFromEnv({ VITE_RUNBOOK_CATALOG: '0' })).toEqual({})
    expect(flagOverridesFromEnv({ VITE_RUNBOOK_CATALOG: '1' })).toEqual({ [FLAG]: true })
  })

  it('adds nothing to the sessions panel while the flag is off', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(document.querySelector('[data-runbook-section]')).not.toBeInTheDocument()
    expect(screen.queryByText('Runbooks')).not.toBeInTheDocument()
    // The sessions panel is otherwise untouched.
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Build bot\./ })).toBeInTheDocument()
  })

  it('mounts exactly one block inside the sessions panel when the flag is on', async () => {
    enableRunbooks()
    const deps = await makeDeps()
    renderWorkspace(deps)

    const rail = screen.getByRole('complementary', { name: 'Bots' })
    const sections = document.querySelectorAll('[data-runbook-section]')
    expect(sections).toHaveLength(1)
    expect(sections[0]).toBe(within(rail).getByText('Runbooks').closest('[data-runbook-section]'))
    expect(within(rail).getByRole('button', { name: /Runbooks/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })
})

describe('runbook section content (DESIGN(2).md)', () => {
  it('lists exactly the four runbooks', () => {
    renderSection()

    const list = screen.getByRole('list', { name: 'Available runbooks' })
    const names = within(list)
      .getAllByRole('button')
      .map((button) => button.textContent)

    expect(names).toHaveLength(4)
    expect(names.map((name) => name?.replace(/\d+ phases$/, '').trim())).toEqual([
      'Ship a release',
      'Triage a failing test',
      'Audit dependencies',
      'Draft release notes',
    ])
    expect(MOCK_RUNBOOKS).toHaveLength(4)
  })

  it('shows the goal prompt, role-agent chips and phase progress', () => {
    renderSection()

    expect(screen.getByText('Goal prompt')).toBeInTheDocument()
    expect(screen.getByText(MOCK_RUNBOOKS[0]!.goal)).toBeInTheDocument()

    const roles = screen.getByRole('list', { name: 'Role agents' })
    expect(within(roles).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Planner',
      'Builder',
      'Verifier',
    ])

    const progress = screen.getByRole('progressbar', { name: 'Phase progress' })
    expect(progress).toHaveAttribute('aria-valuenow', '1')
    expect(progress).toHaveAttribute('aria-valuemax', '4')
    expect(progress).toHaveAttribute('aria-valuetext', 'Phase 1 of 4')
    expect(screen.getByText('Phase 1 of 4')).toBeInTheDocument()
    expect(screen.getByText('Plan').closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it('moves the goal, roles and phases with the selected runbook', () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: /^Audit dependencies/ }))

    expect(screen.getByText(MOCK_RUNBOOKS[2]!.goal)).toBeInTheDocument()
    const roles = screen.getByRole('list', { name: 'Role agents' })
    expect(within(roles).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Auditor',
      'Reviewer',
    ])
    expect(screen.getByRole('progressbar', { name: 'Phase progress' })).toHaveAttribute(
      'aria-valuetext',
      'Phase 1 of 4',
    )
    expect(screen.getByRole('button', { name: /^Audit dependencies/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('collapses and expands the block', () => {
    renderSection()

    const toggle = screen.getByRole('button', { name: /Runbooks/ })
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('list', { name: 'Available runbooks' })).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('list', { name: 'Available runbooks' })).toBeInTheDocument()
  })

  it('links into the bot thread and moves focus there', async () => {
    enableRunbooks()
    const deps = await makeDeps()
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })
    expect(thread).not.toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: "Open the bot's thread" }))

    expect(thread).toHaveFocus()
  })

  it('names no model or vendor brand', () => {
    renderSection()

    expect(
      document.body.textContent?.match(/openai|deepseek|claude|gemini|gpt|llama|anthropic/i),
    ).toBeNull()
  })
})
