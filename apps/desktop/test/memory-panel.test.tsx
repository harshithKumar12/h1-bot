import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DesktopBackend, DesktopDeps } from '../src/renderer/data/types'
import type { MemoryClient, MemoryEntryView } from '../src/renderer/data/memory'
import { NOW, makeDeps, renderWorkspace } from './helpers'

/**
 * The work panel reads memory through `DesktopBackend.memory`, so every test
 * here drives the real SidePanel: the tab appears on the probe, and disappears
 * the moment the runtime does not answer for it.
 */

const TWO_HOURS = 2 * 3_600_000

function fact(overrides: Partial<MemoryEntryView> = {}): MemoryEntryView {
  return {
    id: 'mem_tone',
    key: 'tone',
    kind: 'fact',
    value: 'Plain sentences.',
    tags: ['style'],
    createdAt: NOW - TWO_HOURS,
    updatedAt: NOW - TWO_HOURS,
    ...overrides,
  }
}

function summary(): MemoryEntryView {
  return {
    id: 'mem_summary',
    key: 'task:task_ledger',
    kind: 'summary',
    value: { goal: 'Summarise the weekly notes' },
    tags: ['summary'],
    createdAt: NOW - 25 * 60_000,
    updatedAt: NOW - 25 * 60_000,
  }
}

function workflow(overrides: Partial<MemoryEntryView> = {}): MemoryEntryView {
  return {
    id: 'mem_wf',
    key: 'workflow:task_ledger',
    kind: 'workflow',
    status: 'proposed',
    value: { name: 'Nightly triage', goal: 'Sort new issues into the queue.' },
    tags: ['workflow', 'learned'],
    createdAt: NOW - 10 * 60_000,
    updatedAt: NOW - 10 * 60_000,
    ...overrides,
  }
}

/** A mutable in-memory `MemoryClient`, so a mutation is visible on reload. */
function fakeMemory(
  initial: readonly MemoryEntryView[],
  options: { readonly botEnabled?: boolean } = {},
): MemoryClient {
  const rows = [...initial]
  let botEnabled = options.botEnabled ?? true
  const usage = (): { entries: number; bytes: number; budgetBytes: number } => ({
    entries: rows.length,
    bytes: 640,
    budgetBytes: 262_144,
  })

  return {
    status: (botId) =>
      Promise.resolve({ enabled: true, botId, botEnabled, usage: usage(), entries: [...rows] }),
    optIn: (botId, enabled) => {
      botEnabled = enabled
      return Promise.resolve({ botId, botEnabled })
    },
    search: (_botId, text) =>
      Promise.resolve(rows.filter((row) => JSON.stringify(row).toLowerCase().includes(text.toLowerCase()))),
    update: (id, patch) => {
      const index = rows.findIndex((row) => row.id === id)
      const row = rows[index]
      if (row === undefined) return Promise.reject(new Error('memory_not_found'))
      const next: MemoryEntryView = { ...row, ...patch, updatedAt: NOW }
      rows.splice(index, 1, next)
      return Promise.resolve(next)
    },
    remove: (id) => {
      const index = rows.findIndex((row) => row.id === id)
      if (index === -1) return Promise.resolve(false)
      rows.splice(index, 1)
      return Promise.resolve(true)
    },
    forgetAll: () => {
      const deleted = rows.length
      rows.splice(0, rows.length)
      return Promise.resolve(deleted)
    },
    exportBot: (botId) =>
      Promise.resolve({ version: 1, botId, exportedAt: NOW, usage: usage(), entries: [...rows] }),
    workflows: () => Promise.resolve(rows.filter((row) => row.kind === 'workflow')),
    setWorkflowStatus: (id, _botId, action) => {
      const index = rows.findIndex((row) => row.id === id)
      const row = rows[index]
      if (row === undefined) return Promise.reject(new Error('memory_not_found'))
      const next: MemoryEntryView = {
        ...row,
        status: action === 'confirm' ? 'confirmed' : 'dismissed',
        updatedAt: NOW,
      }
      rows.splice(index, 1, next)
      return Promise.resolve(next)
    },
  }
}

function panelBackend(deps: DesktopDeps, overrides: Partial<DesktopBackend>): DesktopBackend {
  return {
    refresh: () =>
      Promise.resolve({
        account: deps.account,
        entitlement: deps.entitlement,
        connectivity: deps.connectivity,
        bots: deps.bots,
        threads: deps.threads,
        liveSteps: deps.liveSteps,
        routines: deps.routines,
      }),
    createBot: () => Promise.reject(new Error('createBot is not used here')),
    updateBot: () => Promise.reject(new Error('updateBot is not used here')),
    deleteBot: () => Promise.reject(new Error('deleteBot is not used here')),
    canCreateBot: () => Promise.resolve(true),
    canStartTask: () => Promise.resolve(true),
    setRoutineState: () => Promise.reject(new Error('setRoutineState is not used here')),
    exportDiagnostics: () => Promise.resolve({}),
    subscribe: () => () => undefined,
    ...overrides,
  }
}

function openPanel(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
  return screen.getByRole('complementary', { name: 'Work panel' })
}

async function openMemoryTab(panel: HTMLElement): Promise<void> {
  fireEvent.click(await within(panel).findByRole('tab', { name: 'Memory' }))
}

describe('memory tab (M1/FB8)', () => {
  it('keeps the four tabs when the backend has no memory client', async () => {
    const deps = await makeDeps()
    renderWorkspace({ ...deps, backend: panelBackend(deps, {}) })

    const panel = openPanel()
    expect(within(panel).getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Automation',
      'Browser',
      'Review',
      'Terminal',
    ])
  })

  it('hides the tab when the runtime does not answer for memory', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact()])
    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        memory: { ...client, status: () => Promise.reject(new Error('unknown_route')) },
      }),
    })

    const panel = openPanel()
    expect(within(panel).getAllByRole('tab')).toHaveLength(4)
    expect(within(panel).queryByRole('tab', { name: 'Memory' })).not.toBeInTheDocument()
  })

  it('lists entries with their type and age', async () => {
    const deps = await makeDeps()
    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, { memory: fakeMemory([fact(), summary(), workflow()]) }),
    })

    const panel = openPanel()
    await openMemoryTab(panel)

    expect(await within(panel).findByText('tone')).toBeInTheDocument()
    expect(within(panel).getByText('Fact')).toBeInTheDocument()
    expect(within(panel).getByText('2h ago')).toBeInTheDocument()
    expect(within(panel).getByText('task:task_ledger')).toBeInTheDocument()
    expect(within(panel).getByText('25m ago')).toBeInTheDocument()
    // The workflow lives in its own section, not in the entry list.
    expect(within(panel).getByText('Nightly triage')).toBeInTheDocument()
    expect(within(panel).getByText('Proposed')).toBeInTheDocument()
    expect(within(panel).getByText('10m ago')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Confirm Nightly triage' })).toBeInTheDocument()
  })

  it('asks the bot to opt in before it shows anything', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact()], { botEnabled: false })
    const optIn = vi.spyOn(client, 'optIn')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)

    expect(await within(panel).findByText(/Memory is off for this bot/)).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: 'Turn on memory' }))

    expect(optIn).toHaveBeenCalledWith('bot_build', true)
    expect(await within(panel).findByText('tone')).toBeInTheDocument()
  })

  it('searches, then clears back to the full list', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact(), summary()])
    const search = vi.spyOn(client, 'search')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)
    expect(await within(panel).findByText('tone')).toBeInTheDocument()

    fireEvent.change(within(panel).getByLabelText('Search memory'), { target: { value: 'plain' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Search' }))

    expect(search).toHaveBeenCalledWith('bot_build', 'plain')
    expect(await within(panel).findByText('tone')).toBeInTheDocument()
    expect(within(panel).queryByText('task:task_ledger')).not.toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Clear' }))
    expect(within(panel).getByText('task:task_ledger')).toBeInTheDocument()
  })

  it('edits a value inline as JSON', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact()])
    const update = vi.spyOn(client, 'update')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)
    fireEvent.click(await within(panel).findByRole('button', { name: 'Edit tone' }))

    const field = within(panel).getByLabelText('Value')
    fireEvent.change(field, { target: { value: '{"tone":"warm"}' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))

    expect(update).toHaveBeenCalledWith('mem_tone', { value: { tone: 'warm' } })
    expect(await screen.findByText('Memory updated.')).toBeInTheDocument()
    expect(within(panel).getByText('{"tone":"warm"}')).toBeInTheDocument()
  })

  it('deletes one entry only after a second click', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact()])
    const remove = vi.spyOn(client, 'remove')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)

    fireEvent.click(await within(panel).findByRole('button', { name: 'Delete tone' }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete tone' }))

    expect(remove).toHaveBeenCalledWith('mem_tone')
    expect(await within(panel).findByText('Nothing remembered yet')).toBeInTheDocument()
  })

  it('forgets everything only after an explicit confirmation', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact(), summary()])
    const forgetAll = vi.spyOn(client, 'forgetAll')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)
    fireEvent.click(await within(panel).findByRole('button', { name: 'Forget all' }))

    expect(forgetAll).not.toHaveBeenCalled()
    expect(within(panel).getByText(/It cannot be undone/)).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Confirm forget all' }))

    expect(forgetAll).toHaveBeenCalledWith('bot_build')
    expect(await within(panel).findByText('Nothing remembered yet')).toBeInTheDocument()
    expect(screen.getByText('Forgot 2 memories.')).toBeInTheDocument()
  })

  it('exports the bot memory through the route', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([fact()])
    const exportBot = vi.spyOn(client, 'exportBot')
    const createObjectURL = vi.fn(() => 'blob:memory')
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)
    fireEvent.click(await within(panel).findByRole('button', { name: 'Export' }))

    expect(exportBot).toHaveBeenCalledWith('bot_build')
    expect(await screen.findByText('Memory exported.')).toBeInTheDocument()
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('confirms one learned workflow and dismisses another', async () => {
    const deps = await makeDeps()
    const client = fakeMemory([
      fact(),
      workflow(),
      workflow({ id: 'mem_wf_2', key: 'workflow:task_triage', value: { name: 'Release notes' } }),
    ])
    const setWorkflowStatus = vi.spyOn(client, 'setWorkflowStatus')
    renderWorkspace({ ...deps, backend: panelBackend(deps, { memory: client }) })

    const panel = openPanel()
    await openMemoryTab(panel)
    fireEvent.click(await within(panel).findByRole('button', { name: 'Confirm Nightly triage' }))

    expect(setWorkflowStatus).toHaveBeenCalledWith('mem_wf', 'bot_build', 'confirm')
    expect(await screen.findByText('Workflow confirmed.')).toBeInTheDocument()
    expect(within(panel).getByText('Confirmed')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Confirm Nightly triage' })).not.toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Dismiss Release notes' }))

    expect(setWorkflowStatus).toHaveBeenCalledWith('mem_wf_2', 'bot_build', 'dismiss')
    expect(await screen.findByText('Workflow dismissed.')).toBeInTheDocument()
    expect(within(panel).queryByText('Release notes')).not.toBeInTheDocument()
  })
})
