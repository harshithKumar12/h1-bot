import {
  BrowserAutomationEngine,
  BrowserTakeoverError,
  defaultProfileRoot,
  type BrowserBackend,
  type BrowserFrame,
  type BrowserFrameListener,
  type BrowserSessionView,
  type BrowserTakeoverHolder,
  type BrowserTakeoverState,
} from '@h1bot/automation'
import type {
  BrowserAction,
  BrowserOpenOptions,
  BrowserScreenshot,
  PermissionLevel,
  PermissionPort,
} from '@h1bot/contracts'
import type { DurableRuntime } from '@h1bot/runtime'
import { conflict, notFound } from './errors.js'

/**
 * The Browser tab's service (FB7).
 *
 * One engine per bot, created on first use and closed on shutdown. The service
 * is only constructed when the `browser-driver` flag is on; with the flag off
 * the routes report `enabled: false` and nothing launches.
 */

export interface BrowserServiceOptions {
  readonly enabled: boolean
  readonly dataDir: string
  readonly permission: PermissionPort
  readonly runtime: Pick<DurableRuntime, 'getBot'>
  /** Resolves (and creates) the bot's workspace folder. */
  readonly workspaceFor: (botId: string) => string
  readonly profileRoot?: string
  readonly headless?: boolean
  /** Hard navigation boundary; empty means no host restriction. */
  readonly allowedHosts?: readonly string[]
  readonly frameIntervalMs?: number
  readonly backend?: BrowserBackend
  readonly now?: () => number
  readonly logger?: (line: string) => void
}

export interface BrowserStatusView {
  readonly enabled: boolean
  readonly session: BrowserSessionView | null
}

export class BrowserService {
  private readonly options: BrowserServiceOptions
  private readonly engines = new Map<string, BrowserAutomationEngine>()

  constructor(options: BrowserServiceOptions) {
    this.options = options
  }

  get enabled(): boolean {
    return this.options.enabled
  }

  async status(botId: string): Promise<BrowserStatusView> {
    if (!this.options.enabled) return { enabled: false, session: null }
    return { enabled: true, session: this.engines.get(botId)?.view() ?? null }
  }

  async open(botId: string, options: BrowserOpenOptions & { readonly url?: string } = {}): Promise<BrowserSessionView> {
    const engine = await this.ensureEngine(botId)
    await this.guard(() => engine.open(options))
    const view = engine.view()
    if (view === null) throw new Error('The browser session did not start')
    return view
  }

  async act(
    botId: string,
    action: BrowserAction,
    actor: 'agent' | 'user' = 'agent',
  ): Promise<{ readonly session: BrowserSessionView; readonly snapshot: unknown }> {
    const engine = this.requireEngine(botId)
    const snapshot =
      actor === 'user'
        ? await this.guard(() => engine.actAsUser(engine.view()?.sessionId ?? '', action))
        : await this.guard(() => engine.act(engine.view()?.sessionId ?? '', action))
    const view = engine.view()
    if (view === null) throw new Error('The browser session disappeared')
    return { session: view, snapshot }
  }

  async screenshot(botId: string): Promise<BrowserScreenshot> {
    const engine = this.requireEngine(botId)
    const sessionId = engine.view()?.sessionId ?? ''
    return this.guard(() => engine.screenshot(sessionId))
  }

  async close(botId: string): Promise<void> {
    const engine = this.engines.get(botId)
    if (engine === undefined) return
    this.engines.delete(botId)
    await engine.closeAll()
  }

  beginTakeover(botId: string, holder: BrowserTakeoverHolder): BrowserTakeoverState {
    const engine = this.requireEngine(botId)
    return this.guardSync(() => engine.beginTakeover(holder))
  }

  endTakeover(botId: string, holder: BrowserTakeoverHolder): void {
    const engine = this.requireEngine(botId)
    this.guardSync(() => engine.endTakeover(holder))
  }

  subscribe(botId: string, listener: BrowserFrameListener): () => void {
    const engine = this.engines.get(botId)
    if (engine === undefined) return () => undefined
    return engine.onFrame(listener)
  }

  async closeAll(): Promise<void> {
    const engines = [...this.engines.values()]
    this.engines.clear()
    await Promise.all(engines.map((engine) => engine.closeAll().catch(() => undefined)))
  }

  private requireEngine(botId: string): BrowserAutomationEngine {
    if (!this.options.enabled) {
      throw notFound('browser_disabled', 'Browser control is not enabled in this build')
    }
    const engine = this.engines.get(botId)
    if (engine === undefined) {
      throw notFound('browser_not_running', 'No browser session is open for this bot')
    }
    return engine
  }

  private async ensureEngine(botId: string): Promise<BrowserAutomationEngine> {
    if (!this.options.enabled) {
      throw notFound('browser_disabled', 'Browser control is not enabled in this build')
    }
    const existing = this.engines.get(botId)
    if (existing !== undefined) return existing
    const bot = await this.options.runtime.getBot(botId)
    if (bot === null) throw notFound('unknown_bot', 'That bot does not exist')
    const permissionLevel: PermissionLevel = bot.permissionLevel
    const engine = new BrowserAutomationEngine({
      botId,
      workspaceDir: this.options.workspaceFor(botId),
      permissionLevel,
      profileRoot: this.options.profileRoot ?? defaultProfileRoot(this.options.dataDir),
      permission: this.options.permission,
      ...(this.options.headless === undefined ? {} : { headless: this.options.headless }),
      ...(this.options.allowedHosts === undefined ? {} : { allowedHosts: this.options.allowedHosts }),
      ...(this.options.frameIntervalMs === undefined ? {} : { frameIntervalMs: this.options.frameIntervalMs }),
      ...(this.options.backend === undefined ? {} : { backend: this.options.backend }),
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      onDecision: (record) => {
        this.options.logger?.(
          `browser ${record.actor} ${record.action}: ${record.decision} (${record.tier})`,
        )
      },
    })
    this.engines.set(botId, engine)
    return engine
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      throw translate(error)
    }
  }

  private guardSync<T>(run: () => T): T {
    try {
      return run()
    } catch (error) {
      throw translate(error)
    }
  }
}

/**
 * Turn driver failures into the server's own error shapes: a live take-over is
 * a conflict (the request is valid but refused right now), not a 500.
 */
function translate(error: unknown): unknown {
  if (error instanceof BrowserTakeoverError) {
    return conflict(error.code, error.message)
  }
  if (isBrowserCode(error, 'browser_takeover_active')) {
    return conflict('browser_takeover_active', (error as Error).message)
  }
  if (isBrowserCode(error, 'browser_disabled') || isBrowserCode(error, 'browser_not_running')) {
    return notFound((error as { code: string }).code, (error as Error).message)
  }
  return error
}

function isBrowserCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code
}

export type { BrowserFrame, BrowserTakeoverHolder, BrowserTakeoverState }
