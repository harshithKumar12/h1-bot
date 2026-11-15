import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DesktopBackend, DesktopDeps } from '../src/renderer/data/types'
import { NOW, makeDeps, renderWorkspace } from './helpers'

/**
 * A full `DesktopBackend` fake: the workspace syncs through `refresh` and
 * `subscribe`, while the work panel reads the L6 routes. Only the methods a
 * test overrides are ever called.
 */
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

describe('work panel wiring (L6)', () => {
  it('lists runtime triggers, workflows and MCP servers when a backend is present', async () => {
    const deps = await makeDeps()
    const listTriggers = vi.fn(() =>
      Promise.resolve([{ id: 'trigger_1', kind: 'schedule', enabled: true }]),
    )
    const listWorkflows = vi.fn(() =>
      Promise.resolve([{ id: 'workflow_1', name: 'Nightly triage', enabled: false }]),
    )
    const listMcpServers = vi.fn(() =>
      Promise.resolve([{ id: 'mcp_fs', info: { name: 'Filesystem' }, tools: [{ name: 'read_file' }] }]),
    )
    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, { listTriggers, listWorkflows, listMcpServers }),
    })

    const panel = openPanel()

    expect(await within(panel).findByText('schedule')).toBeInTheDocument()
    expect(within(panel).getByText('Enabled')).toBeInTheDocument()
    expect(await within(panel).findByText('Nightly triage')).toBeInTheDocument()
    expect(await within(panel).findByText('Filesystem')).toBeInTheDocument()
    expect(within(panel).getByText('1 tool')).toBeInTheDocument()
    expect(listTriggers).toHaveBeenCalledTimes(1)
    expect(listWorkflows).toHaveBeenCalledTimes(1)
    expect(listMcpServers).toHaveBeenCalledTimes(1)
  })

  it('reviews checkpoints, shows a diff and reverts only after confirmation', async () => {
    const deps = await makeDeps()
    const taskId = deps.bots.find((bot) => bot.id === 'bot_build')?.taskId
    expect(taskId).toBeDefined()

    const listCheckpoints = vi.fn(() =>
      Promise.resolve([
        { id: 'cp_1', label: 'After tests', createdAt: NOW, hasSnapshot: true, files: 1 },
      ]),
    )
    const checkpointDiff = vi.fn(() =>
      Promise.resolve({
        checkpointId: 'cp_1',
        truncated: false,
        files: [{ path: 'src/app.ts', status: 'modified' as const, beforeBytes: 10, afterBytes: 12 }],
      }),
    )
    const revertCheckpoint = vi.fn(() =>
      Promise.resolve({ restored: ['src/app.ts'], removed: [] }),
    )
    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, { listCheckpoints, checkpointDiff, revertCheckpoint }),
    })

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Review' }))

    expect(await within(panel).findByText('After tests')).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: 'Diff After tests' }))

    expect(await within(panel).findByText('src/app.ts')).toBeInTheDocument()
    expect(within(panel).getByText('modified')).toBeInTheDocument()
    expect(checkpointDiff).toHaveBeenCalledWith(taskId, 'cp_1')

    fireEvent.click(within(panel).getByRole('button', { name: 'Revert' }))
    expect(within(panel).getByRole('button', { name: 'Confirm revert' })).toBeInTheDocument()
    expect(revertCheckpoint).not.toHaveBeenCalled()

    fireEvent.click(within(panel).getByRole('button', { name: 'Confirm revert' }))
    expect(revertCheckpoint).toHaveBeenCalledWith(taskId, 'cp_1')
    expect(await screen.findByText('Checkpoint reverted: 1 restored, 0 removed.')).toBeInTheDocument()
    expect(within(panel).queryByText('src/app.ts')).not.toBeInTheDocument()
  })

  it('keeps the Browser tab honest with a live backend', async () => {
    const deps = await makeDeps()
    renderWorkspace({ ...deps, backend: panelBackend(deps, {}) })

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Browser' }))

    // The fake backend has no browser routes, so the tab says so rather than
    // pretending a session exists.
    expect(within(panel).getByText('Browser control is not wired')).toBeInTheDocument()
  })

  it('lists the workspace tree under Review → All files', async () => {
    const deps = await makeDeps()
    const workspaceTree = vi.fn(() =>
      Promise.resolve({
        path: '.',
        truncated: false,
        entries: [
          { path: 'src', name: 'src', type: 'directory' as const, size: 0, mtimeMs: NOW, depth: 0 },
          {
            path: 'src/app.ts',
            name: 'app.ts',
            type: 'file' as const,
            size: 1024,
            mtimeMs: NOW,
            depth: 1,
          },
        ],
      }),
    )
    renderWorkspace({ ...deps, backend: panelBackend(deps, { workspaceTree }) })

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Review' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'All files' }))

    expect(await within(panel).findByText('app.ts')).toBeInTheDocument()
    expect(within(panel).getByText('src')).toBeInTheDocument()
    expect(within(panel).getByText('Folder')).toBeInTheDocument()
    expect(within(panel).getByText('1.0 KB')).toBeInTheDocument()
    expect(workspaceTree).toHaveBeenCalledWith('bot_build')
  })

  it('shows an honest empty state when the workspace tree is empty or missing', async () => {
    const deps = await makeDeps()
    const workspaceTree = vi.fn(() => Promise.resolve({ path: '.', truncated: false, entries: [] }))
    const { unmount } = renderWorkspace({ ...deps, backend: panelBackend(deps, { workspaceTree }) })

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Review' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'All files' }))
    expect(await within(panel).findByText('No files in this workspace yet')).toBeInTheDocument()
    unmount()

    renderWorkspace({ ...deps, backend: panelBackend(deps, {}) })
    const second = openPanel()
    fireEvent.click(within(second).getByRole('tab', { name: 'Review' }))
    fireEvent.click(within(second).getByRole('button', { name: 'All files' }))
    expect(within(second).getByText('No files to show')).toBeInTheDocument()
  })

  it('reports a workspace route failure without inventing files', async () => {
    const deps = await makeDeps()
    const workspaceTree = vi.fn(() => Promise.reject(new Error('route down')))
    renderWorkspace({ ...deps, backend: panelBackend(deps, { workspaceTree }) })

    const panel = openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: 'Review' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'All files' }))

    expect(await within(panel).findByText('Could not read the workspace')).toBeInTheDocument()
    expect(within(panel).queryByText('No files in this workspace yet')).not.toBeInTheDocument()
  })
})
