import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { type ApprovalOutcome, type Entitlement, type PermissionLevel } from '@h1bot/contracts'
import type {
  AccountRecord,
  BotRecord,
  Connectivity,
  DesktopDeps,
  LiveStep,
  ModelSettingsView,
  RoutineRecord,
  ThreadItem,
} from '../../data/types'
import { DEFAULT_MODEL, isModelConfigured, modelLabel } from '../../data/types'
import type { VoiceInput } from '../../data/transcription'
import { useRuntimeTask } from '../../data/runtime-hooks'
import { initialsOf, uid } from '../../lib/format'
import {
  buildBanners,
  effectiveBotLimit,
  isLocked,
  lockedReason as lockedReasonFor,
  planLine,
  readOnlyBotIds,
  readOnlyReason as readOnlyReasonFor,
} from '../../lib/plan'
import { useGlobalShortcuts } from '../../lib/shortcuts'
import { LINKS } from '../../config/links'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'
import { ToastStack, type ToastItem } from '../ui/ToastStack'
import { BotList } from './BotList'
import { Thread } from './Thread'
import { PANEL_TABS, SidePanel, type PanelTab } from './SidePanel'
import { CommandPalette, type PaletteAction } from '../overlays/CommandPalette'
import { SettingsDialog } from '../overlays/SettingsDialog'
import { BotDialog, type BotDraft } from '../overlays/BotDialog'
import { NewTaskDialog, type TaskDraft } from '../overlays/NewTaskDialog'
import { PluginsDialog } from '../overlays/PluginsDialog'
import { HarnessPanel } from '../harness/HarnessPanel'
import type { SendInput } from './Composer'

export interface WorkspaceProps {
  readonly deps: DesktopDeps
  readonly account?: AccountRecord
  readonly entitlement?: Entitlement
  readonly connectivity?: Connectivity
  /** Push-to-talk (D15); defaults to `deps.voice`. */
  readonly voice?: VoiceInput
  readonly onSignOut: () => void
  readonly initialBotId?: string
}

type Overlay =
  | { readonly kind: 'palette' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'new-task' }
  | { readonly kind: 'bot'; readonly bot?: BotRecord }
  | { readonly kind: 'plugins' }
  | { readonly kind: 'harness' }
  | { readonly kind: 'profile' }
  | { readonly kind: 'menu'; readonly botId: string }
  | { readonly kind: 'delete'; readonly bot: BotRecord }
  | null

const TINTS = ['sky', 'pink', 'mint', 'amber'] as const

const PANEL_TAB_KEY = 'h1bot.workPanel.tab'
const PANEL_MIN = 320
const PANEL_MAX = 560
const PANEL_DEFAULT = 380

function downloadJson(value: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function isPanelTab(value: string | null): value is PanelTab {
  return value !== null && (value === 'memory' || PANEL_TABS.some((entry) => entry.id === value))
}

/** The local server's error code, when the call came back as a `LocalApiError`. */
function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  const code = (error as { readonly code?: unknown }).code
  return typeof code === 'string' ? code : null
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

function storedPanelTab(): PanelTab {
  try {
    const value = window.localStorage.getItem(PANEL_TAB_KEY)
    return isPanelTab(value) ? value : 'automation'
  } catch {
    return 'automation'
  }
}

function focusComposer(): void {
  document.querySelector<HTMLTextAreaElement>('[data-region="thread"] .composer__input')?.focus()
}

export function Workspace({
  deps,
  account = deps.account,
  entitlement = deps.entitlement,
  connectivity = deps.connectivity,
  voice = deps.voice,
  onSignOut,
  initialBotId,
}: WorkspaceProps) {
  const [bots, setBots] = useState<BotRecord[]>(() => [...deps.bots])
  const [threads, setThreads] = useState<Record<string, ThreadItem[]>>(() => ({ ...deps.threads }))
  const [routines, setRoutines] = useState<RoutineRecord[]>(() => [...deps.routines])
  const [liveSteps, setLiveSteps] = useState<Record<string, LiveStep[]>>(() => ({ ...deps.liveSteps }))
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (initialBotId !== undefined && deps.bots.some((bot) => bot.id === initialBotId)) return initialBotId
    return deps.bots[0]?.id ?? null
  })
  const [overlay, setOverlay] = useState<Overlay>(() =>
    deps.harnessPreview === undefined ? null : { kind: 'harness' },
  )
  const [defaultPermission, setDefaultPermission] = useState<PermissionLevel>('workspace_write')
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [resumingId, setResumingId] = useState<string | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  /**
   * The endpoint, model name and "is a key saved" live in the local server's
   * database, not in browser storage (F4). `null` means "not read yet": the
   * workspace does not block a task on a guess.
   */
  const [modelView, setModelView] = useState<ModelSettingsView | null>(null)
  const [modelVersion, setModelVersion] = useState(0)
  // The work panel starts closed on every launch (design-desktop §6).
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<PanelTab>(storedPanelTab)
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT)
  const [resizing, setResizing] = useState(false)
  const dragStart = useRef<{ readonly x: number; readonly width: number } | null>(null)
  const now = deps.now()

  const selected = bots.find((bot) => bot.id === selectedId) ?? null
  const task = useRuntimeTask(deps.runtime, selected?.taskId)
  const locked = isLocked(entitlement, now)
  const lockedReason = lockedReasonFor(entitlement, now)
  const readOnlyIds = readOnlyBotIds(bots, entitlement, now)
  const selectedReadOnly = selected !== null && readOnlyIds.has(selected.id)
  const readOnlyReason = readOnlyReasonFor()
  const banners = buildBanners(entitlement, connectivity, now, bots)

  /**
   * Why a task cannot start yet, or `null` when it can. Empty means "nothing
   * configured", which the composer labels "Set up a model" instead of letting
   * the run fail after it is queued (F4).
   */
  const modelProblemFor = (bot: BotRecord | null): string | null => {
    const view = modelView
    if (view === null) return null
    const configured = isModelConfigured(bot?.model) || isModelConfigured(view.model)
    if (!configured) return 'Set up a model'
    if (!view.hasKey) return 'Add your model API key'
    return null
  }
  const selectedModelProblem = modelProblemFor(selected)

  const pendingByBot = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const [botId, items] of Object.entries(threads)) {
      const pending = items.filter(
        (item) => item.kind === 'approval' && item.outcome === undefined && item.expired !== true,
      ).length
      if (pending > 0) counts[botId] = pending
    }
    return counts
  }, [threads])

  const selectedTools = useMemo(() => {
    if (selected === null) return []
    return (threads[selected.id] ?? []).filter(
      (item): item is Extract<ThreadItem, { kind: 'tool' }> => item.kind === 'tool',
    )
  }, [selected, threads])

  const selectedRoutines = useMemo(
    () => (selected === null ? [] : routines.filter((routine) => routine.botId === selected.id)),
    [selected, routines],
  )

  const pushToast = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToasts((current) => [...current, { id: uid('toast'), message, tone }])
  }, [])
  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  useEffect(() => {
    if (selectedId !== null && bots.some((bot) => bot.id === selectedId)) return
    setSelectedId(bots[0]?.id ?? null)
  }, [bots, selectedId])

  useEffect(() => {
    try {
      window.localStorage.setItem(PANEL_TAB_KEY, panelTab)
    } catch {
      // A locked-down profile may refuse storage; the tab still works in memory.
    }
  }, [panelTab])

  useEffect(() => {
    if (!resizing) return
    const onMove = (event: PointerEvent): void => {
      const start = dragStart.current
      if (start === null) return
      const delta = start.x - event.clientX
      setPanelWidth(Math.min(PANEL_MAX, Math.max(PANEL_MIN, start.width + delta)))
    }
    const stop = (): void => setResizing(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
    }
  }, [resizing])

  // With a live backend, bots and threads come from the local server and are
  // refreshed when a runtime event arrives. The mock deps leave this inert.
  useEffect(() => {
    const backend = deps.backend
    if (backend === undefined) return
    let active = true
    let busy = false
    let queued = false
    const sync = async (): Promise<void> => {
      if (busy) {
        queued = true
        return
      }
      busy = true
      try {
        const snapshot = await backend.refresh()
        if (!active) return
        setBots(snapshot.bots)
        setThreads(snapshot.threads)
        setLiveSteps(snapshot.liveSteps)
        if (snapshot.routines !== undefined) setRoutines([...snapshot.routines])
      } catch {
        if (active) pushToast('Could not reach the local server.', 'error')
      } finally {
        busy = false
        if (queued) {
          queued = false
          void sync()
        }
      }
    }
    void sync()
    const unsubscribe = backend.subscribe(() => {
      void sync()
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [deps.backend, pushToast])

  useEffect(() => {
    let active = true
    void deps.settings
      .read()
      .then((view) => {
        if (active) setModelView(view)
      })
      .catch(() => {
        if (active) setModelView(null)
      })
    return () => {
      active = false
    }
  }, [deps.settings, modelVersion])

  useEffect(() => {
    if (overlay?.kind !== 'profile' && overlay?.kind !== 'menu') return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-keep-overlay]') !== null) return
      setOverlay(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [overlay])

  const selectBot = useCallback((botId: string) => {
    setSelectedId(botId)
    setBots((current) => current.map((bot) => (bot.id === botId ? { ...bot, unread: 0 } : bot)))
    setOverlay(null)
  }, [])

  const openNewTask = (): void => {
    setOverlay(bots.length === 0 ? { kind: 'bot' } : { kind: 'new-task' })
  }

  const cycleRegions = (backwards: boolean): void => {
    if (overlay !== null) return
    const names = panelOpen ? ['bots', 'thread', 'panel'] : ['bots', 'thread']
    const regions = names
      .map((name) => document.querySelector<HTMLElement>(`[data-region="${name}"]`))
      .filter((element): element is HTMLElement => element !== null)
    if (regions.length === 0) return
    const active = document.activeElement
    const index = regions.findIndex((region) => region.contains(active))
    const next =
      index === -1
        ? backwards
          ? regions.length - 1
          : 0
        : (index + (backwards ? -1 : 1) + regions.length) % regions.length
    regions[next]?.focus()
  }

  useGlobalShortcuts(
    {
      toggleCommand: () => setOverlay((current) => (current?.kind === 'palette' ? null : { kind: 'palette' })),
      focusSearch: () => document.querySelector<HTMLInputElement>('[data-bot-search]')?.focus(),
      newTask: openNewTask,
      settings: () =>
        setOverlay((current) => (current?.kind === 'settings' ? null : { kind: 'settings' })),
      togglePanel: () => setPanelOpen((value) => !value),
      cycleRegions,
      escape: () => {
        if (overlay !== null) {
          setOverlay(null)
          return
        }
        focusComposer()
      },
    },
    true,
  )

  const dispatchGoal = async (
    bot: BotRecord,
    text: string,
    attachments: SendInput['attachments'],
    permissionLevel: PermissionLevel,
  ): Promise<boolean> => {
    const liveTask = bot.id === selectedId ? task : null
    const canReply =
      liveTask !== null &&
      (liveTask.state === 'running' ||
        liveTask.state === 'waiting_approval' ||
        liveTask.state === 'paused' ||
        liveTask.state === 'queued')

    try {
      let taskId = bot.taskId
      if (!canReply) {
        const problem = modelProblemFor(bot)
        if (problem !== null) {
          pushToast(`${problem} before starting a task.`, 'error')
          setOverlay({ kind: 'settings' })
          return false
        }
        const backend = deps.backend
        if (backend !== undefined && !(await backend.canStartTask())) {
          pushToast('Your plan has ended. New tasks are locked; history is still available.', 'error')
          return false
        }
        const created = await deps.runtime.createTask({
          botId: bot.id,
          goal: text,
          workspaceDir: bot.workspaceDir,
          permissionLevel,
          model: bot.model,
          idempotencyKey: uid('task'),
          ...(bot.standingInstructions === '' ? {} : { instructions: bot.standingInstructions }),
        })
        await deps.runtime.transition(created.id, 'running')
        taskId = created.id
      }

      const message: ThreadItem = {
        kind: 'message',
        id: uid('msg'),
        role: 'user',
        text,
        ts: deps.now(),
        attachments,
      }
      setThreads((current) => ({ ...current, [bot.id]: [...(current[bot.id] ?? []), message] }))
      setBots((current) =>
        current.map((entry) =>
          entry.id === bot.id
            ? {
                ...entry,
                taskId,
                status: 'running',
                lastActivity: text,
                lastActivityAt: deps.now(),
                unread: 0,
              }
            : entry,
        ),
      )
      return true
    } catch (error) {
      // The server is the authority: a model that is not ready comes back as a
      // 409 with the message the user should act on, not a fatal run failure.
      const code = errorCode(error)
      if (code === 'model_missing' || code === 'model_key_missing') {
        pushToast(errorMessage(error, 'Set up a model in Settings before starting a task.'), 'error')
        setOverlay({ kind: 'settings' })
        return false
      }
      pushToast('Could not start the task. Check the runtime and try again.', 'error')
      return false
    }
  }

  const sendFromComposer = async (input: SendInput): Promise<boolean> => {
    if (selected === null) return false
    if (locked) {
      pushToast(lockedReason ?? 'New tasks are locked.', 'error')
      return false
    }
    if (selectedReadOnly) {
      pushToast(readOnlyReason, 'error')
      return false
    }
    return dispatchGoal(selected, input.text, input.attachments, input.permissionLevel)
  }

  const startTaskFromDialog = async (draft: TaskDraft): Promise<boolean> => {
    const bot = bots.find((entry) => entry.id === draft.botId)
    if (bot === undefined) return false
    if (locked) {
      pushToast(lockedReason ?? 'New tasks are locked.', 'error')
      return false
    }
    if (readOnlyIds.has(bot.id)) {
      pushToast(readOnlyReason, 'error')
      return false
    }
    const started = await dispatchGoal(bot, draft.goal, [], draft.permissionLevel)
    if (started) {
      setSelectedId(bot.id)
      setOverlay(null)
      pushToast('Task started')
    }
    return started
  }

  const decide = async (
    botId: string,
    row: Extract<ThreadItem, { kind: 'approval' }>,
    outcome: ApprovalOutcome,
  ): Promise<void> => {
    setDecidingId(row.id)
    try {
      await deps.runtime.approve(row.taskId, row.requestId, outcome)
      if (outcome === 'approved') {
        const current = await deps.runtime.getTask(row.taskId)
        if (current?.state === 'waiting_approval') await deps.runtime.transition(row.taskId, 'running')
      }
      setThreads((current) => ({
        ...current,
        [botId]: (current[botId] ?? []).map((item) =>
          item.id === row.id && item.kind === 'approval'
            ? { ...item, outcome, decidedAt: deps.now() }
            : item,
        ),
      }))
      setBots((current) =>
        current.map((bot) =>
          bot.id === botId
            ? {
                ...bot,
                status: outcome === 'approved' ? 'running' : 'needs_you',
                lastActivity: `${outcome === 'approved' ? 'Approved' : 'Rejected'}: ${row.operation}`,
                lastActivityAt: deps.now(),
                unread: 0,
              }
            : bot,
        ),
      )
      pushToast(outcome === 'approved' ? 'Approved' : 'Rejected')
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
      if (code === 'approval_expired' || code === 'unknown_approval') {
        // The ask died with an earlier process or timed out; it must not stay
        // approvable. Settle the row locally, then let the next sync confirm.
        setThreads((current) => ({
          ...current,
          [botId]: (current[botId] ?? []).map((item) =>
            item.id === row.id && item.kind === 'approval'
              ? { ...item, expired: true, decidedAt: deps.now() }
              : item,
          ),
        }))
        pushToast('This approval expired before it was answered.', 'error')
        return
      }
      if (code === 'approval_already_resolved') {
        const backend = deps.backend
        if (backend !== undefined) {
          try {
            const snapshot = await backend.refresh()
            setBots(snapshot.bots)
            setThreads(snapshot.threads)
            setLiveSteps(snapshot.liveSteps)
          } catch {
            // The next event-driven sync catches up.
          }
        }
        pushToast('That approval was already decided.', 'error')
        return
      }
      pushToast('Could not save the decision. Try again.', 'error')
    } finally {
      setDecidingId(null)
    }
  }

  /**
   * Continue a task that is parked on an ask nobody can answer any more (the
   * process that held it is gone). The step runs again and asks afresh, which
   * is what the runtime already does for a resume (S10 D2, HX2).
   */
  const resumeParked = async (): Promise<void> => {
    if (selected === null || task === null) return
    const botId = selected.id
    setResumingId(task.id)
    try {
      await deps.runtime.transition(task.id, 'running')
      setBots((current) =>
        current.map((bot) =>
          bot.id === botId
            ? { ...bot, status: 'running', lastActivity: 'Resumed', lastActivityAt: deps.now() }
            : bot,
        ),
      )
      pushToast('Task resumed')
    } catch (error) {
      pushToast(errorMessage(error, 'Could not resume the task. Try again.'), 'error')
    } finally {
      setResumingId(null)
    }
  }

  const createBot = async (draft: BotDraft): Promise<void> => {
    const backend = deps.backend
    if (backend !== undefined) {
      if (!(await backend.canCreateBot())) {
        pushToast('Your plan does not allow another bot. History stays available.', 'error')
        return
      }
      try {
        const created = await backend.createBot(draft)
        setBots((current) => [...current, created])
        setThreads((current) => ({ ...current, [created.id]: [] }))
        setLiveSteps((current) => ({ ...current, [created.id]: [] }))
        setSelectedId(created.id)
        setOverlay(null)
        pushToast('Bot created')
      } catch {
        pushToast('Could not create the bot. Check the local server and try again.', 'error')
      }
      return
    }

    const id = uid('bot')
    const tint = TINTS[bots.length % TINTS.length] ?? 'sky'
    const bot: BotRecord = {
      id,
      name: draft.name,
      initials: initialsOf(draft.name),
      tint,
      status: 'idle',
      lastActivity: 'Created just now',
      lastActivityAt: deps.now(),
      unread: 0,
      workspaceDir: draft.workspaceDir,
      permissionLevel: draft.permissionLevel,
      model: modelView?.model ?? DEFAULT_MODEL,
      standingInstructions: draft.standingInstructions,
    }
    setBots((current) => [...current, bot])
    setThreads((current) => ({ ...current, [id]: [] }))
    setLiveSteps((current) => ({ ...current, [id]: [] }))
    setSelectedId(id)
    setOverlay(null)
    pushToast('Bot created')
  }

  const editBot = async (id: string, draft: BotDraft): Promise<void> => {
    const backend = deps.backend
    if (backend !== undefined) {
      try {
        const updated = await backend.updateBot(id, draft)
        setBots((current) => current.map((bot) => (bot.id === id ? updated : bot)))
        setOverlay(null)
        pushToast('Bot updated')
      } catch {
        pushToast('Could not update the bot. Check the local server and try again.', 'error')
      }
      return
    }

    setBots((current) =>
      current.map((bot) =>
        bot.id === id
          ? {
              ...bot,
              name: draft.name,
              initials: initialsOf(draft.name),
              workspaceDir: draft.workspaceDir,
              permissionLevel: draft.permissionLevel,
              standingInstructions: draft.standingInstructions,
            }
          : bot,
      ),
    )
    setOverlay(null)
    pushToast('Bot updated')
  }

  const deleteBot = async (id: string): Promise<void> => {
    const backend = deps.backend
    if (backend !== undefined) {
      try {
        await backend.deleteBot(id)
      } catch {
        pushToast('Could not delete the bot. Check the local server and try again.', 'error')
        return
      }
    }
    setBots((current) => current.filter((bot) => bot.id !== id))
    setThreads((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setOverlay(null)
    pushToast('Bot deleted')
  }

  const toggleRoutine = (routineId: string): void => {
    const routine = routines.find((entry) => entry.id === routineId)
    if (routine === undefined) return
    const paused = routine.state === 'scheduled'
    const nextState = paused ? 'paused' : 'scheduled'
    setRoutines((current) =>
      current.map((entry) => (entry.id === routineId ? { ...entry, state: nextState } : entry)),
    )
    const backend = deps.backend
    if (backend !== undefined) {
      // The server owns the trigger; a rejection rolls the optimistic row back.
      void backend.setRoutineState(routineId, nextState).catch(() => {
        setRoutines((current) =>
          current.map((entry) => (entry.id === routineId ? { ...entry, state: routine.state } : entry)),
        )
        pushToast('Could not update that routine.', 'error')
        return null
      })
    }
    pushToast(paused ? 'Routine paused' : 'Routine resumed')
  }

  const createRoutine = (): void => {
    pushToast('Creating routines needs the local runtime, which does not report them yet.', 'error')
  }

  const handleSignOut = (): void => {
    setOverlay(null)
    onSignOut()
  }

  const managePlan = (): void => deps.openExternal(LINKS.account)
  const manageComputers = (): void => deps.openExternal(LINKS.computers)

  const exportDiagnostics = async (): Promise<void> => {
    const backend = deps.backend
    if (backend === undefined) return
    try {
      const bundle = await backend.exportDiagnostics()
      downloadJson(bundle, 'h1bot-diagnostics.json')
      pushToast('Diagnostics saved')
    } catch {
      pushToast('Could not export diagnostics. Check the local server.', 'error')
    }
  }

  const paletteActions: PaletteAction[] = [
    { id: 'new-task', label: 'New task', hint: 'Ctrl N', icon: 'plus', run: openNewTask },
    {
      id: 'new-bot',
      label: 'New bot',
      icon: 'bot',
      run: () => setOverlay({ kind: 'bot' }),
    },
    {
      id: 'settings',
      label: 'Open settings',
      hint: 'Ctrl ,',
      icon: 'settings',
      run: () => setOverlay({ kind: 'settings' }),
    },
    {
      id: 'plugins',
      label: 'Open plugins',
      icon: 'plug',
      run: () => setOverlay({ kind: 'plugins' }),
    },
    {
      id: 'harness',
      label: 'Approvals and safety',
      icon: 'shield',
      run: () => setOverlay({ kind: 'harness' }),
    },
  ]

  const selectedPending = selected === null ? 0 : (pendingByBot[selected.id] ?? 0)
  const hasToolActivity = selectedTools.length > 0

  return (
    <div
      className={`workspace${panelOpen ? ' workspace--panel-open' : ''}`}
      style={{ '--panel-width': `${panelWidth}px` } as CSSProperties}
    >
      <BotList
        bots={bots}
        selectedId={selectedId}
        pendingByBot={pendingByBot}
        account={account}
        planDetail={planLine(entitlement, now)}
        botsUsed={bots.length}
        botLimit={effectiveBotLimit(entitlement, now)}
        pluginsCount={deps.plugins.length}
        online={connectivity.online}
        locked={locked}
        lockedReason={lockedReason}
        profileOpen={overlay?.kind === 'profile'}
        menuBotId={overlay?.kind === 'menu' ? overlay.botId : null}
        now={now}
        readOnlyIds={readOnlyIds}
        onSelect={selectBot}
        onNewBot={() => setOverlay({ kind: 'bot' })}
        onOpenPlugins={() => setOverlay({ kind: 'plugins' })}
        onOpenSettings={() => setOverlay({ kind: 'settings' })}
        onToggleProfile={() =>
          setOverlay((current) => (current?.kind === 'profile' ? null : { kind: 'profile' }))
        }
        onOpenMenu={(botId) =>
          setOverlay((current) =>
            current?.kind === 'menu' && current.botId === botId ? null : { kind: 'menu', botId },
          )
        }
        onEditBot={(bot) => setOverlay({ kind: 'bot', bot })}
        onDeleteBot={(bot) => setOverlay({ kind: 'delete', bot })}
        onManagePlan={managePlan}
        onManageComputers={manageComputers}
        onSignOut={handleSignOut}
      />

      {selected === null ? (
        <section className="pane thread thread--empty" aria-label="Workspace" tabIndex={-1} data-region="thread">
          <div className="empty-state">
            <h1 className="empty-state__title">Create your first bot</h1>
            <p className="empty-state__text">
              A bot holds one workspace folder and a permission level. Its tasks stay on this computer.
            </p>
            <ol className="empty-steps">
              <li className="empty-step">
                <span className="empty-step__number">1</span>
                <div className="empty-step__body">
                  <p className="empty-step__title">Connect a model</p>
                  <p className="empty-step__text">Point H1bot at an OpenAI-compatible endpoint.</p>
                </div>
                <button type="button" className="btn btn--glass btn--sm" onClick={() => setOverlay({ kind: 'settings' })}>
                  Open settings
                </button>
              </li>
              <li className="empty-step">
                <span className="empty-step__number">2</span>
                <div className="empty-step__body">
                  <p className="empty-step__title">Choose a workspace folder</p>
                  <p className="empty-step__text">The bot stays inside this folder.</p>
                </div>
                <button type="button" className="btn btn--glass btn--sm" onClick={() => setOverlay({ kind: 'bot' })}>
                  Create bot
                </button>
              </li>
              <li className="empty-step">
                <span className="empty-step__number">3</span>
                <div className="empty-step__body">
                  <p className="empty-step__title">Describe a goal</p>
                  <p className="empty-step__text">Use the composer once the bot exists.</p>
                </div>
                <span className="empty-step__muted">Then</span>
              </li>
            </ol>
            <button type="button" className="btn btn--primary" onClick={() => setOverlay({ kind: 'bot' })}>
              <Icon name="plus" size={15} />
              Create a bot
            </button>
          </div>
        </section>
      ) : (
        <Thread
          bot={selected}
          items={threads[selected.id] ?? []}
          task={task}
          liveSteps={liveSteps[selected.id] ?? []}
          pendingApprovals={selectedPending}
          banners={banners}
          locked={locked}
          lockedReason={lockedReason}
          modelProblem={selectedModelProblem}
          readOnly={selectedReadOnly}
          decidingId={decidingId}
          resuming={resumingId !== null && task !== null && resumingId === task.id}
          panelOpen={panelOpen}
          hasToolActivity={hasToolActivity}
          onDecision={(row, outcome) => void decide(selected.id, row, outcome)}
          onResume={() => void resumeParked()}
          {...(voice === undefined ? {} : { voice })}
          onSend={sendFromComposer}
          onEditBot={() => setOverlay({ kind: 'bot', bot: selected })}
          onDeleteBot={() => setOverlay({ kind: 'delete', bot: selected })}
          onManagePlan={managePlan}
          onOpenSettings={() => setOverlay({ kind: 'settings' })}
          onOpenHarness={() => setOverlay({ kind: 'harness' })}
          onTogglePanel={() => setPanelOpen((value) => !value)}
        />
      )}

      {panelOpen ? (
        <div
          className={`panel-split${resizing ? ' panel-split--active' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize work panel"
          aria-valuenow={panelWidth}
          aria-valuemin={PANEL_MIN}
          aria-valuemax={PANEL_MAX}
          tabIndex={0}
          onPointerDown={(event) => {
            dragStart.current = { x: event.clientX, width: panelWidth }
            setResizing(true)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            setPanelWidth((value) =>
              Math.min(PANEL_MAX, Math.max(PANEL_MIN, value + (event.key === 'ArrowLeft' ? 16 : -16))),
            )
          }}
        />
      ) : null}

      {panelOpen ? (
        <SidePanel
          bot={selected}
          tools={selectedTools}
          routines={selectedRoutines}
          entitlement={entitlement}
          tab={panelTab}
          activityDot={hasToolActivity}
          backend={deps.backend}
          taskId={task?.id}
          now={now}
          onTabChange={setPanelTab}
          onToggleRoutine={toggleRoutine}
          onManagePlan={managePlan}
          onCreateRoutine={createRoutine}
          onNotify={pushToast}
          onClose={() => setPanelOpen(false)}
        />
      ) : null}

      {overlay?.kind === 'palette' ? (
        <CommandPalette
          bots={bots}
          pendingByBot={pendingByBot}
          now={now}
          actions={paletteActions}
          onClose={() => setOverlay(null)}
          onSelectBot={selectBot}
        />
      ) : null}

      {overlay?.kind === 'settings' ? (
        <SettingsDialog
          settings={deps.settings}
          secrets={deps.secrets}
          account={account}
          entitlement={entitlement}
          botsUsed={bots.length}
          now={now}
          defaultPermission={defaultPermission}
          onDefaultPermissionChange={setDefaultPermission}
          onSaved={() => setModelVersion((version) => version + 1)}
          onSignOut={handleSignOut}
          onManagePlan={managePlan}
          onManageComputers={manageComputers}
          onExportDiagnostics={deps.backend === undefined ? undefined : () => void exportDiagnostics()}
          onToast={pushToast}
          onClose={() => setOverlay(null)}
        />
      ) : null}

      {overlay?.kind === 'new-task' ? (
        <NewTaskDialog
          bots={bots}
          defaultBotId={selectedId}
          locked={locked}
          lockedReason={lockedReason}
          readOnlyBotIds={readOnlyIds}
          onStart={startTaskFromDialog}
          onNewBot={() => setOverlay({ kind: 'bot' })}
          onManagePlan={managePlan}
          onClose={() => setOverlay(null)}
        />
      ) : null}

      {overlay?.kind === 'bot' ? (
        <BotDialog
          mode={overlay.bot === undefined ? 'create' : 'edit'}
          bot={overlay.bot}
          model={overlay.bot?.model ?? modelView?.model ?? null}
          botsUsed={bots.length}
          botLimit={effectiveBotLimit(entitlement, now)}
          defaultPermission={defaultPermission}
          locked={locked}
          lockedReason={lockedReason}
          onSubmit={(draft) => {
            if (overlay.bot === undefined) {
              void createBot(draft)
            } else {
              void editBot(overlay.bot.id, draft)
            }
          }}
          onDelete={
            overlay.bot === undefined ? undefined : () => setOverlay({ kind: 'delete', bot: overlay.bot as BotRecord })
          }
          onManagePlan={managePlan}
          onClose={() => setOverlay(null)}
        />
      ) : null}

      {overlay?.kind === 'delete' ? (
        <Dialog
          title={`Delete ${overlay.bot.name}?`}
          onClose={() => setOverlay(null)}
          size="sm"
          footer={
            <>
              <button type="button" className="btn btn--ghost" onClick={() => setOverlay(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn--danger" onClick={() => void deleteBot(overlay.bot.id)}>
                Delete bot
              </button>
            </>
          }
        >
          <p className="form__text">
            This removes the bot and its place in the list. Task history stored by the local runtime is not deleted.
          </p>
          <p className="form__text">
            Workspace: <span className="mono">{overlay.bot.workspaceDir}</span>
          </p>
          <p className="form__text">Model: {modelLabel(overlay.bot.model)}</p>
        </Dialog>
      ) : null}

      {overlay?.kind === 'plugins' ? (
        <PluginsDialog
          pluginsCount={deps.plugins.length}
          entitlement={entitlement}
          onManagePlan={managePlan}
          onClose={() => setOverlay(null)}
        />
      ) : null}

      {overlay?.kind === 'harness' ? (
        <HarnessPanel
          client={deps.harness}
          bot={selected}
          bots={bots}
          taskId={task?.id}
          accountName={account.name}
          now={now}
          onClose={() => setOverlay(null)}
          onNotify={pushToast}
        />
      ) : null}

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  )
}
