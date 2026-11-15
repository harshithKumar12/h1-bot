import type {
  AutonomyLevel,
  BotId,
  BrowserAction,
  BrowserDriverPort,
  BrowserOpenOptions,
  BrowserSnapshot,
  BrowserScreenshot,
  PermissionContext,
  PermissionLevel,
  PermissionPort,
  TaskId,
} from '@h1bot/contracts'
import type { BrowserBackend, BrowserBackendSession } from './backend.js'
import { CdpBrowserBackend } from './cdp-backend.js'
import { BrowserError } from './errors.js'
import { BrowserGate, type BrowserActor, type BrowserPolicyRecord } from './gate.js'
import { BrowserLiveView, type BrowserFrameListener } from './live.js'
import { BrowserProfileStore } from './profile.js'
import { BrowserTakeoverController, type BrowserTakeoverHolder, type BrowserTakeoverState } from './takeover.js'
import { newId } from '../util.js'

/**
 * The browser session engine (X4/FB7).
 *
 * One engine owns one bot's session: its own profile directory, its own browser
 * process, its own take-over lease and live view. Actions are classified before
 * they run, refused while a human holds control, and recorded afterwards. The
 * engine implements the frozen `BrowserDriverPort`, so the automation execution
 * adapter can use it without a contract change.
 */

export interface BrowserEngineOptions {
  readonly botId: BotId
  readonly taskId?: TaskId
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly autonomy?: AutonomyLevel
  /** Directory that holds every bot's profile; this bot gets one subdirectory. */
  readonly profileRoot: string
  readonly backend?: BrowserBackend
  readonly permission?: PermissionPort
  /** Hard navigation boundary; empty or absent means no host restriction. */
  readonly allowedHosts?: readonly string[]
  readonly headless?: boolean
  readonly viewport?: { readonly width: number; readonly height: number }
  readonly executablePath?: string
  readonly now?: () => number
  readonly frameIntervalMs?: number
  readonly settleMs?: number
  readonly onFrame?: BrowserFrameListener
  readonly onDecision?: (record: BrowserPolicyRecord) => void
}

export interface BrowserSessionView {
  readonly sessionId: string
  readonly botId: BotId
  readonly url: string
  readonly title: string
  readonly startedAt: number
  readonly headless: boolean
  readonly processId: number | null
  readonly takeover: BrowserTakeoverState | null
  readonly snapshot: BrowserSnapshot | null
}

interface ActiveSession {
  readonly id: string
  readonly backend: BrowserBackendSession
  readonly startedAt: number
  readonly headless: boolean
  readonly allowedHosts: readonly string[]
  lastUrl: string
  lastTitle: string
  lastSnapshot: BrowserSnapshot | null
}

const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const

export class BrowserAutomationEngine implements BrowserDriverPort {
  private readonly options: BrowserEngineOptions
  private readonly profiles: BrowserProfileStore
  private readonly gate: BrowserGate
  private readonly takeover: BrowserTakeoverController
  private readonly now: () => number
  private session: ActiveSession | null = null
  private liveView: BrowserLiveView | null = null
  private closed = false

  constructor(options: BrowserEngineOptions) {
    this.options = options
    this.profiles = new BrowserProfileStore(options.profileRoot)
    this.now = options.now ?? Date.now
    this.takeover = new BrowserTakeoverController(this.now)
    this.gate = new BrowserGate({
      context: () => this.permissionContext(),
      ...(options.permission === undefined ? {} : { permission: options.permission }),
      ...(options.onDecision === undefined ? {} : { onDecision: options.onDecision }),
      now: this.now,
    })
  }

  get botId(): BotId {
    return this.options.botId
  }

  get profileDir(): string {
    return this.profiles.pathFor(this.options.botId)
  }

  /**
   * Start the browser and return the first snapshot. Idempotent: a second call
   * returns the current page instead of launching a second process.
   */
  async open(options: BrowserOpenOptions & { readonly url?: string } = {}): Promise<BrowserSnapshot> {
    if (this.closed) throw new BrowserError('browser_not_running', 'This browser engine is closed')
    const existing = this.session
    if (existing !== null) return this.snapshotOf(existing)
    const profileDir = this.profiles.ensure(this.options.botId)
    const headless = options.headless ?? this.options.headless ?? false
    const viewport = options.viewport ?? this.options.viewport ?? DEFAULT_VIEWPORT
    const backend = this.options.backend ?? new CdpBrowserBackend({ now: this.now })
    let backendSession: BrowserBackendSession
    try {
      backendSession = await backend.open({
        profileDir,
        headless,
        viewport,
        ...(this.options.executablePath === undefined ? {} : { executablePath: this.options.executablePath }),
      })
    } catch (error) {
      if (error instanceof BrowserError) throw error
      throw new BrowserError(
        'browser_launch_failed',
        `The browser did not start (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    const session: ActiveSession = {
      id: newId('browser'),
      backend: backendSession,
      startedAt: this.now(),
      headless,
      allowedHosts: options.allowedHosts ?? this.options.allowedHosts ?? [],
      lastUrl: 'about:blank',
      lastTitle: '',
      lastSnapshot: null,
    }
    this.session = session
    this.liveView = new BrowserLiveView({
      capture: () => session.backend.page.screenshot(session.id, this.now()),
      describe: () => ({ url: session.lastUrl, title: session.lastTitle }),
      ...(this.options.frameIntervalMs === undefined ? {} : { intervalMs: this.options.frameIntervalMs }),
      now: this.now,
    })
    if (typeof options.url === 'string' && options.url !== '') {
      return this.act(session.id, { kind: 'navigate', url: options.url })
    }
    return this.snapshotOf(session)
  }

  async read(sessionId: string): Promise<BrowserSnapshot | null> {
    const session = this.session
    if (session === null || session.id !== sessionId) return null
    try {
      return await this.snapshotOf(session)
    } catch {
      // A crashed page reads as absent rather than throwing into a task loop.
      return null
    }
  }

  async act(sessionId: string, action: BrowserAction): Promise<BrowserSnapshot> {
    return this.runAction(sessionId, action, 'agent')
  }

  /** A human acting during take-over; still classified and recorded. */
  async actAsUser(sessionId: string, action: BrowserAction): Promise<BrowserSnapshot> {
    return this.runAction(sessionId, action, 'user')
  }

  async screenshot(sessionId: string): Promise<BrowserScreenshot> {
    const session = this.requireSession(sessionId)
    try {
      return await session.backend.page.screenshot(session.id, this.now())
    } catch (error) {
      if (error instanceof BrowserError) throw error
      throw new BrowserError('browser_screenshot_failed', 'The browser did not return an image')
    }
  }

  async close(sessionId: string): Promise<void> {
    const session = this.session
    if (session === null || session.id !== sessionId) return
    this.session = null
    this.takeover.clear(session.id)
    this.liveView?.close()
    this.liveView = null
    await session.backend.page.close().catch(() => undefined)
  }

  async closeAll(): Promise<void> {
    this.closed = true
    const session = this.session
    if (session === null) {
      this.liveView?.close()
      this.liveView = null
      return
    }
    this.session = null
    this.takeover.clear(session.id)
    this.liveView?.close()
    this.liveView = null
    await session.backend.page.close().catch(() => undefined)
  }

  view(): BrowserSessionView | null {
    const session = this.session
    if (session === null) return null
    return {
      sessionId: session.id,
      botId: this.options.botId,
      url: session.lastUrl,
      title: session.lastTitle,
      startedAt: session.startedAt,
      headless: session.headless,
      processId: session.backend.processId,
      takeover: this.takeover.active(session.id),
      snapshot: session.lastSnapshot,
    }
  }

  beginTakeover(holder: BrowserTakeoverHolder): BrowserTakeoverState {
    const session = this.requireSession()
    return this.takeover.begin(session.id, holder)
  }

  endTakeover(holder: BrowserTakeoverHolder): void {
    const session = this.requireSession()
    this.takeover.end(session.id, holder)
  }

  takeoverState(): BrowserTakeoverState | null {
    const session = this.session
    return session === null ? null : this.takeover.active(session.id)
  }

  onTakeoverChange(listener: (state: BrowserTakeoverState | null) => void): () => void {
    return this.takeover.on(listener)
  }

  onFrame(listener: BrowserFrameListener): () => void {
    if (this.liveView === null) return () => undefined
    return this.liveView.subscribe(listener)
  }

  /** Capture one frame now (used to paint the tab immediately on subscribe). */
  async captureFrame(): Promise<void> {
    const live = this.liveView
    if (live === null) return
    await live.captureFrame()
  }

  private async runAction(
    sessionId: string,
    action: BrowserAction,
    actor: BrowserActor,
  ): Promise<BrowserSnapshot> {
    const session = this.requireSession(sessionId)
    if (actor === 'agent' && this.takeover.isActive(session.id)) {
      const state = this.takeover.active(session.id)
      throw new BrowserError(
        'browser_takeover_active',
        'A person is controlling this browser right now; the bot cannot act until it is handed back',
        { holder: state?.holder.id },
      )
    }
    await this.gate.authorize(
      action,
      {
        url: session.lastUrl,
        elements: session.lastSnapshot?.elements ?? [],
        allowedHosts: session.allowedHosts,
      },
      actor,
    )
    await this.dispatch(session, action)
    const snapshot = await this.snapshotOf(session)
    if (this.liveView?.hasSubscribers() === true) {
      await this.liveView.captureFrame().catch(() => undefined)
    }
    return snapshot
  }

  private async dispatch(session: ActiveSession, action: BrowserAction): Promise<void> {
    switch (action.kind) {
      case 'navigate':
        await session.backend.page.navigate(action.url)
        return
      case 'click':
        await session.backend.page.click(action.ref)
        await this.settle()
        return
      case 'type':
        await session.backend.page.type(action.ref, action.text)
        await this.settle()
        return
      case 'press':
        await session.backend.page.press(action.key)
        await this.settle()
        return
      case 'scroll':
        await session.backend.page.scroll(action.dy)
        await this.settle()
        return
      case 'wait':
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.max(0, Math.min(action.ms, 30_000)))
          if (typeof timer.unref === 'function') timer.unref()
        })
        return
      default:
        throw new BrowserError('browser_script_refused', 'That browser action is not supported')
    }
  }

  private async snapshotOf(session: ActiveSession): Promise<BrowserSnapshot> {
    const snapshot = await session.backend.page.snapshot(session.id, this.now())
    session.lastSnapshot = snapshot
    session.lastUrl = snapshot.url
    session.lastTitle = snapshot.title
    return snapshot
  }

  private requireSession(sessionId?: string): ActiveSession {
    const session = this.session
    if (session === null) {
      throw new BrowserError('browser_not_running', 'No browser session is open for this bot')
    }
    if (sessionId !== undefined && session.id !== sessionId) {
      throw new BrowserError('browser_not_running', 'That browser session is not running')
    }
    return session
  }

  private permissionContext(): PermissionContext {
    return {
      botId: this.options.botId,
      taskId: this.options.taskId ?? `browser-${this.options.botId}`,
      workspaceDir: this.options.workspaceDir,
      level: this.options.permissionLevel,
    }
  }

  private async settle(): Promise<void> {
    const settleMs = this.options.settleMs ?? 150
    if (settleMs <= 0) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, settleMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }
}
