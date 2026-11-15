import { act, fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type {
  BrowserFrameRecord,
  BrowserSessionRecord,
  DesktopBackend,
  DesktopDeps,
} from '../src/renderer/data/types'
import { NOW, makeDeps, renderWorkspace } from './helpers'

/**
 * Browser tab (FB7). The panel is a viewer plus a take-over control: it never
 * opens a page itself, it asks the local runtime and then follows the frames.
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

function openBrowserTab(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
  const panel = screen.getByRole('complementary', { name: 'Work panel' })
  fireEvent.click(within(panel).getByRole('tab', { name: 'Browser' }))
  return panel
}

function sessionRecord(botId: string): BrowserSessionRecord {
  return {
    sessionId: 'browser_1',
    botId,
    url: 'https://example.com/docs',
    title: 'Docs',
    startedAt: NOW,
    headless: false,
    processId: 4242,
    takeover: null,
    snapshot: null,
  }
}

function frameRecord(): BrowserFrameRecord {
  return {
    sessionId: 'browser_1',
    mimeType: 'image/png',
    data: 'iVBORw0KGgo=',
    byteLength: 12,
    url: 'https://example.com/docs',
    title: 'Docs',
    at: NOW,
  }
}

describe('browser tab (FB7)', () => {
  it('with the flag off changes nothing but the Browser tab message', async () => {
    const deps = await makeDeps()
    const bot = deps.bots[0]
    expect(bot).toBeDefined()
    const subscribeBrowser = vi.fn(() => () => undefined)
    const browserOpen = vi.fn(() => Promise.reject(new Error('must not open with the flag off')))
    const browserAct = vi.fn(() => Promise.reject(new Error('must not act with the flag off')))
    const browserBeginTakeover = vi.fn(() =>
      Promise.reject(new Error('must not take over with the flag off')),
    )

    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        browserStatus: () => Promise.resolve({ enabled: false, session: null }),
        subscribeBrowser,
        browserOpen,
        browserAct,
        browserBeginTakeover,
      }),
    })

    // The sessions layout itself is unchanged: rail, thread and all four tabs.
    expect(screen.getByRole('complementary', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: new RegExp(`Conversation with ${bot?.name ?? ''}`) })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show work panel' }))
    const panel = screen.getByRole('complementary', { name: 'Work panel' })
    for (const tab of ['Automation', 'Browser', 'Review', 'Terminal']) {
      expect(within(panel).getByRole('tab', { name: tab })).toBeInTheDocument()
    }
    fireEvent.click(within(panel).getByRole('tab', { name: 'Browser' }))

    expect(await within(panel).findByText('Browser control is off')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Open browser' })).not.toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Take over' })).not.toBeInTheDocument()
    // Nothing launched, acted, held a lease or subscribed to frames.
    expect(browserOpen).not.toHaveBeenCalled()
    expect(browserAct).not.toHaveBeenCalled()
    expect(browserBeginTakeover).not.toHaveBeenCalled()
    expect(subscribeBrowser).not.toHaveBeenCalled()
  })

  it('says the feature is off rather than showing an empty session', async () => {
    const deps = await makeDeps()
    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        browserStatus: () => Promise.resolve({ enabled: false, session: null }),
      }),
    })

    const panel = openBrowserTab()
    expect(await within(panel).findByText('Browser control is off')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Open browser' })).not.toBeInTheDocument()
  })

  it('starts a session, then paints live frames for that bot', async () => {
    const deps = await makeDeps()
    const bot = deps.bots[0]
    expect(bot).toBeDefined()
    const botId = bot?.id ?? ''

    const listeners: Array<(frame: BrowserFrameRecord) => void> = []
    const subscribeBrowser = vi.fn(
      (_botId: string, listener: (frame: BrowserFrameRecord) => void) => {
        listeners.push(listener)
        return () => undefined
      },
    )
    const browserOpen = vi.fn(() => Promise.resolve(sessionRecord(botId)))

    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        browserStatus: () => Promise.resolve({ enabled: true, session: null }),
        browserOpen,
        subscribeBrowser,
      }),
    })

    const panel = openBrowserTab()
    fireEvent.change(await within(panel).findByLabelText('Page address'), {
      target: { value: 'https://example.com/docs' },
    })
    fireEvent.click(within(panel).getByRole('button', { name: 'Open browser' }))

    expect(await within(panel).findByText('Docs — https://example.com/docs')).toBeInTheDocument()
    expect(browserOpen).toHaveBeenCalledWith(botId, 'https://example.com/docs')
    expect(subscribeBrowser).toHaveBeenCalledWith(botId, expect.any(Function))

    await act(async () => {
      for (const listener of listeners) listener(frameRecord())
    })
    expect(await within(panel).findByAltText('Live browser view')).toHaveAttribute(
      'src',
      'data:image/png;base64,iVBORw0KGgo=',
    )
  })

  it('takes over, warns that the bot is paused, and hands back', async () => {
    const deps = await makeDeps()
    const botId = deps.bots[0]?.id ?? ''
    const begin = vi.fn(() =>
      Promise.resolve({
        sessionId: 'browser_1',
        holder: { id: 'local-user', kind: 'user' as const, label: 'This window' },
        since: NOW,
      }),
    )
    const end = vi.fn(() => Promise.resolve())

    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        browserStatus: () => Promise.resolve({ enabled: true, session: sessionRecord(botId) }),
        browserBeginTakeover: begin,
        browserEndTakeover: end,
      }),
    })

    const panel = openBrowserTab()
    fireEvent.click(await within(panel).findByRole('button', { name: 'Take over' }))

    expect(await within(panel).findByText('You are in control')).toBeInTheDocument()
    expect(within(panel).getByText('The bot cannot act on this page until you hand it back.')).toBeInTheDocument()
    expect(begin).toHaveBeenCalledWith(botId, {
      id: 'local-user',
      kind: 'user',
      label: 'This window',
    })

    fireEvent.click(within(panel).getByRole('button', { name: 'Hand back' }))
    expect(await within(panel).findByRole('button', { name: 'Take over' })).toBeInTheDocument()
    expect(within(panel).queryByText('You are in control')).not.toBeInTheDocument()
    expect(end).toHaveBeenCalledWith(botId, {
      id: 'local-user',
      kind: 'user',
      label: 'This window',
    })
  })

  it('surfaces a refused take-over as a message and keeps the lease unknown', async () => {
    const deps = await makeDeps()
    const botId = deps.bots[0]?.id ?? ''

    renderWorkspace({
      ...deps,
      backend: panelBackend(deps, {
        browserStatus: () => Promise.resolve({ enabled: true, session: sessionRecord(botId) }),
        browserBeginTakeover: () =>
          Promise.reject(new Error('Someone already has control of this browser session')),
      }),
    })

    const panel = openBrowserTab()
    fireEvent.click(await within(panel).findByRole('button', { name: 'Take over' }))

    expect(
      await within(panel).findByText('Someone already has control of this browser session'),
    ).toBeInTheDocument()
    expect(within(panel).queryByText('You are in control')).not.toBeInTheDocument()
  })
})
