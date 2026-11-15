import type { Entitlement, EventEnvelope, PairingCode } from '@h1bot/contracts'
import type {
  AccountRecord,
  BotDraftInput,
  BotRecord,
  BrowserFrameRecord,
  BrowserSessionRecord,
  BrowserScreenshotRecord,
  BrowserSnapshotRecord,
  BrowserStatusRecord,
  BrowserTakeoverHolderRecord,
  BrowserTakeoverRecord,
  Connectivity,
  DesktopBackend,
  DesktopDeps,
  DesktopSnapshot,
  LiveStep,
  RoutineRecord,
  ThreadItem,
} from '../renderer/data/types.js'
import type { LinkConfig } from '../renderer/config/links.js'
import { HttpEntitlementPort } from './entitlement.js'
import { LocalApiClient, parseSseJson, type LocalApiTarget } from './http.js'
import { HttpMemoryClient } from './memory.js'
import { HttpPairingClient, HttpSettingsClient } from './pairing.js'
import { HttpRuntimePort } from './runtime-port.js'
import { HttpSecretsPort } from './secrets-port.js'
import { HttpTranscriptionPort } from './transcribe.js'
import { createMediaRecorderCapture } from '../renderer/lib/voice.js'
import { eventsToThread, type TaskHints } from './threads.js'

interface AccountView {
  readonly email: string
  readonly name: string
  readonly initials: string
  readonly computers: number
}

interface TaskView {
  readonly id: string
  readonly botId: string
  readonly workspaceDir: string
  readonly state?: string
  readonly updatedAt?: number
  readonly todos?: readonly { readonly id: string; readonly title: string; readonly status: string }[]
}

/** The live gate's open approvals, as `GET /api/bootstrap` reports them. */
interface BootstrapApprovalView {
  readonly requestId?: string
  readonly id?: string
}

interface BootstrapView {
  readonly account: AccountView | null
  readonly entitlement: Entitlement | null
  readonly plan: {
    readonly accountId: string | null
    readonly entitlement: Entitlement | null
    readonly online: boolean
    readonly stale: boolean
    readonly fetchedAt: number | null
    readonly error: { readonly code: string; readonly message: string } | null
  }
  readonly connectivity: Connectivity
  readonly links: LinkConfig
  readonly bots: BotView[]
  readonly tasks: TaskView[]
  readonly events: Record<string, EventEnvelope[]>
  readonly approvals?: readonly BootstrapApprovalView[]
  /** Present only when the plan includes automation (server-side gate). */
  readonly routines?: RoutineRecord[]
}

type BotView = BotRecord

export interface CheckpointSummaryView {
  readonly id: string
  readonly label?: string
  readonly stepId?: string
  readonly createdAt: number
  readonly hasSnapshot: boolean
  readonly files?: number
  readonly bytes?: number
}

export type CheckpointFileStatusView = 'added' | 'modified' | 'removed'

export interface CheckpointFileChangeView {
  readonly path: string
  readonly status: CheckpointFileStatusView
  readonly beforeBytes: number | null
  readonly afterBytes: number | null
}

export interface CheckpointDiffView {
  readonly taskId: string
  readonly checkpointId: string
  readonly files: readonly CheckpointFileChangeView[]
  readonly truncated: boolean
}

export interface CheckpointRevertView {
  readonly taskId: string
  readonly checkpointId: string
  readonly restored: readonly string[]
  readonly removed: readonly string[]
}

export type WorkspaceEntryTypeView = 'file' | 'directory' | 'symlink' | 'other'

export interface WorkspaceTreeEntryView {
  readonly path: string
  readonly name: string
  readonly type: WorkspaceEntryTypeView
  readonly size: number
  readonly mtimeMs: number
  readonly depth: number
}

export interface WorkspaceTreeView {
  readonly path: string
  readonly entries: readonly WorkspaceTreeEntryView[]
  readonly truncated: boolean
}

export interface McpToolView {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: unknown
}

export interface McpServerView {
  readonly id: string
  readonly tools: readonly McpToolView[]
  readonly info?: {
    readonly name: string
    readonly version?: string
    readonly protocolVersion?: string
    readonly capabilities?: unknown
  }
}

/** A trigger row as the automation API returns it; kinds carry extra fields. */
export type TriggerView = {
  readonly id: string
  readonly kind: string
  readonly enabled: boolean
  readonly [key: string]: unknown
}

/** A workflow definition as the automation API returns it. */
export type WorkflowView = {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly [key: string]: unknown
}

export interface WorkflowRunView {
  readonly workflowId: string
  readonly taskId: string
  readonly runKey: string
  readonly status: string
  readonly steps: number
  readonly variables: Readonly<Record<string, unknown>>
  readonly output?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

export interface WorkspaceTreeQuery {
  readonly path?: string
  readonly depth?: number
}

/**
 * Placeholder when the control plane has never answered (unpaired or offline).
 *
 * It must never look like an ended plan: `status: 'expired'` would render
 * "Plan ended" for a computer that is merely not connected. A free, active
 * placeholder keeps history readable and lets the connectivity banner (which is
 * driven by `connectivity.online`) carry the real message.
 */
const NO_ENTITLEMENT = (now: number, botsUsed: number): Entitlement => ({
  accountId: '',
  plan: 'free',
  status: 'active',
  botLimit: 2,
  botsUsed,
  deviceLimit: 1,
  trialEndsAt: null,
  periodEndsAt: null,
  features: { automation: false, integrations: false },
  updatedAt: now,
})

function toAccount(view: AccountView | null): AccountRecord {
  return {
    email: view?.email ?? '',
    name: view?.name ?? '',
    initials: view?.initials ?? '?',
    computers: view?.computers ?? 0,
  }
}

function liveStepsFor(tasks: readonly TaskView[]): Record<string, LiveStep[]> {
  const out: Record<string, LiveStep[]> = {}
  for (const task of tasks) {
    out[task.botId] = (task.todos ?? []).map((todo) => ({
      id: todo.id,
      label: todo.title,
      done: todo.status === 'done' || todo.status === 'skipped',
    }))
  }
  return out
}

function threadsFor(
  bots: readonly BotView[],
  tasks: readonly TaskView[],
  events: BootstrapView['events'],
  approvals: readonly BootstrapApprovalView[] | undefined,
): Record<string, ThreadItem[]> {
  const liveApprovalIds =
    approvals === undefined
      ? undefined
      : new Set(
          approvals
            .map((approval) => approval.requestId ?? approval.id)
            .filter((id): id is string => typeof id === 'string' && id !== ''),
        )
  const hints: TaskHints = Object.fromEntries(
    tasks.map((task) => [
      task.id,
      {
        workspaceDir: task.workspaceDir,
        ...(task.state === undefined ? {} : { state: task.state }),
        ...(task.updatedAt === undefined ? {} : { updatedAt: task.updatedAt }),
        ...(liveApprovalIds === undefined ? {} : { liveApprovalIds }),
      },
    ]),
  )
  const byBot: Record<string, Record<string, EventEnvelope[]>> = {}
  for (const task of tasks) {
    const bucket = (byBot[task.botId] ??= {})
    bucket[task.id] = events[task.id] ?? []
  }
  const out: Record<string, ThreadItem[]> = {}
  for (const bot of bots) out[bot.id] = eventsToThread(byBot[bot.id] ?? {}, hints)
  return out
}

/**
 * Live workspace backend: one HTTP client, bootstrap snapshots, bot CRUD and a
 * single SSE subscription. Every value the renderer shows comes from here.
 */
export class HttpDesktopBackend implements DesktopBackend {
  readonly client: LocalApiClient
  readonly memory: HttpMemoryClient
  private readonly entitlement: HttpEntitlementPort
  private readonly now: () => number
  private currentLinks: LinkConfig
  private accountId: string | null = null

  constructor(client: LocalApiClient, links: LinkConfig, now: () => number) {
    this.client = client
    this.memory = new HttpMemoryClient(client)
    this.entitlement = new HttpEntitlementPort(client, now)
    this.now = now
    this.currentLinks = links
  }

  get links(): LinkConfig {
    return this.currentLinks
  }

  async refresh(): Promise<DesktopSnapshot> {
    const view = await this.client.get<BootstrapView>('/api/bootstrap')
    this.currentLinks = view.links
    this.accountId = view.plan.accountId
    const entitlement = view.entitlement ?? view.plan.entitlement ?? NO_ENTITLEMENT(this.now(), view.bots.length)
    return {
      account: toAccount(view.account),
      entitlement,
      connectivity: view.connectivity,
      bots: [...view.bots],
      threads: threadsFor(view.bots, view.tasks, view.events, view.approvals),
      liveSteps: liveStepsFor(view.tasks),
      ...(view.routines === undefined ? {} : { routines: [...view.routines] }),
    }
  }

  async createBot(input: BotDraftInput): Promise<BotRecord> {
    return this.client.post<BotRecord>('/api/bots', {
      name: input.name,
      workspaceDir: input.workspaceDir,
      permissionLevel: input.permissionLevel,
      instructions: input.standingInstructions,
      // Omitted when the draft names no model: the runtime then falls back to
      // the saved Settings model (or its "not configured" placeholder).
      ...(input.model === undefined ? {} : { model: input.model }),
    })
  }

  async updateBot(botId: string, input: BotDraftInput): Promise<BotRecord> {
    return this.client.patch<BotRecord>(`/api/bots/${encodeURIComponent(botId)}`, {
      name: input.name,
      workspaceDir: input.workspaceDir,
      permissionLevel: input.permissionLevel,
      instructions: input.standingInstructions,
      ...(input.model === undefined ? {} : { model: input.model }),
    })
  }

  async deleteBot(botId: string): Promise<void> {
    await this.client.delete(`/api/bots/${encodeURIComponent(botId)}`)
  }

  async canCreateBot(): Promise<boolean> {
    if (this.accountId === null) return false
    return this.entitlement.canCreateBot(this.accountId)
  }

  async canStartTask(): Promise<boolean> {
    if (this.accountId === null) return false
    return this.entitlement.canStartTask(this.accountId)
  }

  async exportDiagnostics(): Promise<Record<string, unknown>> {
    return this.client.get<Record<string, unknown>>('/api/diagnostics/export')
  }

  async setRoutineState(routineId: string, state: 'scheduled' | 'paused'): Promise<RoutineRecord> {
    return this.client.patch<RoutineRecord>(
      `/api/automation/triggers/${encodeURIComponent(routineId)}`,
      { enabled: state === 'scheduled' },
    )
  }

  // ------------------------------------------------------------- checkpoints

  async listCheckpoints(taskId: string): Promise<CheckpointSummaryView[]> {
    return this.client.get<CheckpointSummaryView[]>(
      `/api/tasks/${encodeURIComponent(taskId)}/checkpoints`,
    )
  }

  async checkpointDiff(taskId: string, checkpointId: string): Promise<CheckpointDiffView> {
    return this.client.get<CheckpointDiffView>(
      `/api/tasks/${encodeURIComponent(taskId)}/checkpoints/${encodeURIComponent(checkpointId)}/diff`,
    )
  }

  /** The route requires explicit consent; the bridge never reverts implicitly. */
  async revertCheckpoint(taskId: string, checkpointId: string): Promise<CheckpointRevertView> {
    return this.client.post<CheckpointRevertView>(
      `/api/tasks/${encodeURIComponent(taskId)}/checkpoints/${encodeURIComponent(checkpointId)}/revert`,
      { confirm: true },
    )
  }

  // ------------------------------------------------------------ workspace tree

  async workspaceTree(botId: string, query: WorkspaceTreeQuery = {}): Promise<WorkspaceTreeView> {
    const search = new URLSearchParams({ botId })
    if (query.path !== undefined) search.set('path', query.path)
    if (query.depth !== undefined) search.set('depth', String(query.depth))
    return this.client.get<WorkspaceTreeView>(`/api/workspace/tree?${search.toString()}`)
  }

  // ------------------------------------------------------- MCP and automation
  async listMcpServers(): Promise<McpServerView[]> {
    return this.client.get<McpServerView[]>('/api/automation/mcp/servers')
  }

  async listTriggers(): Promise<TriggerView[]> {
    return this.client.get<TriggerView[]>('/api/automation/triggers')
  }

  async createTrigger(input: Record<string, unknown>): Promise<TriggerView> {
    return this.client.post<TriggerView>('/api/automation/triggers', input)
  }

  async setTriggerEnabled(triggerId: string, enabled: boolean): Promise<TriggerView> {
    return this.client.patch<TriggerView>(
      `/api/automation/triggers/${encodeURIComponent(triggerId)}`,
      { enabled },
    )
  }

  async deleteTrigger(triggerId: string): Promise<void> {
    await this.client.delete(`/api/automation/triggers/${encodeURIComponent(triggerId)}`)
  }

  async fireTrigger(
    triggerId: string,
    payload: Record<string, unknown> = {},
    idempotencyKey?: string,
  ): Promise<WorkflowRunView> {
    return this.client.post<WorkflowRunView>(
      `/api/automation/triggers/${encodeURIComponent(triggerId)}/fire`,
      { payload, ...(idempotencyKey === undefined ? {} : { idempotencyKey }) },
    )
  }

  async listWorkflows(): Promise<WorkflowView[]> {
    return this.client.get<WorkflowView[]>('/api/automation/workflows')
  }

  async createWorkflow(input: Record<string, unknown>): Promise<WorkflowView> {
    return this.client.post<WorkflowView>('/api/automation/workflows', input)
  }

  async deleteWorkflow(workflowId: string): Promise<void> {
    await this.client.delete(`/api/automation/workflows/${encodeURIComponent(workflowId)}`)
  }

  async runWorkflow(
    workflowId: string,
    input: Record<string, unknown> = {},
    idempotencyKey?: string,
  ): Promise<WorkflowRunView> {
    return this.client.post<WorkflowRunView>(
      `/api/automation/workflows/${encodeURIComponent(workflowId)}/run`,
      { input, ...(idempotencyKey === undefined ? {} : { idempotencyKey }) },
    )
  }

  // ---------------------------------------------------------------- browser

  async browserStatus(botId: string): Promise<BrowserStatusRecord> {
    return this.client.get<BrowserStatusRecord>(
      `/api/browser/session?botId=${encodeURIComponent(botId)}`,
    )
  }

  async browserOpen(botId: string, url?: string): Promise<BrowserSessionRecord> {
    return this.client.post<BrowserSessionRecord>('/api/browser/session', {
      botId,
      ...(url === undefined || url.trim() === '' ? {} : { url }),
    })
  }

  async browserAct(
    botId: string,
    action: Parameters<NonNullable<DesktopBackend['browserAct']>>[1],
    actor: 'agent' | 'user' = 'agent',
  ): Promise<{ readonly session: BrowserSessionRecord; readonly snapshot: BrowserSnapshotRecord }> {
    return this.client.post<{ session: BrowserSessionRecord; snapshot: BrowserSnapshotRecord }>(
      '/api/browser/act',
      { botId, action, actor },
    )
  }

  async browserScreenshot(botId: string): Promise<BrowserScreenshotRecord> {
    return this.client.get<BrowserScreenshotRecord>(
      `/api/browser/screenshot?botId=${encodeURIComponent(botId)}`,
    )
  }

  async browserBeginTakeover(
    botId: string,
    holder?: BrowserTakeoverHolderRecord,
  ): Promise<BrowserTakeoverRecord> {
    return this.client.post<BrowserTakeoverRecord>('/api/browser/takeover/begin', {
      botId,
      ...(holder === undefined ? {} : { holder }),
    })
  }

  async browserEndTakeover(botId: string, holder?: BrowserTakeoverHolderRecord): Promise<void> {
    await this.client.post('/api/browser/takeover/end', {
      botId,
      ...(holder === undefined ? {} : { holder }),
    })
  }

  async browserClose(botId: string): Promise<void> {
    await this.client.post('/api/browser/session/close', { botId })
  }

  subscribeBrowser(
    botId: string,
    listener: (frame: BrowserFrameRecord) => void,
    onError?: (error: unknown) => void,
  ): () => void {
    return this.client.openStream(
      `/api/browser/live?botId=${encodeURIComponent(botId)}`,
      (message) => {
        const frame = parseSseJson<BrowserFrameRecord>(message)
        if (frame !== null) listener(frame)
      },
      onError,
    )
  }

  subscribe(listener: (event: { readonly botId: string; readonly taskId: string }) => void): () => void {
    return this.client.openStream('/api/events/stream', (message) => {
      const event = parseSseJson<EventEnvelope>(message)
      if (event === null) return
      listener({ botId: event.botId, taskId: event.taskId })
    })
  }
}

export interface LiveDesktop {
  readonly deps: DesktopDeps
  readonly backend: HttpDesktopBackend
  readonly links: LinkConfig
}

export interface LiveDesktopOptions {
  readonly target: LocalApiTarget
  readonly now?: () => number
  readonly openExternal?: (url: string) => void
  readonly fetchImpl?: typeof fetch
  /** Feature flag (D15); the renderer only attaches voice deps when this is true. */
  readonly transcription?: boolean
}

/**
 * Build the renderer's `DesktopDeps` from a running local server. The desktop
 * shell (S9) writes the descriptor file and hands the URL + launch token to the
 * renderer; the token is only ever held by this client.
 */
export async function createLiveDesktop(options: LiveDesktopOptions): Promise<LiveDesktop> {
  const now = options.now ?? (() => Date.now())
  const client = new LocalApiClient(options.target, options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl })
  const backend = new HttpDesktopBackend(client, DEFAULT_LINKS_FALLBACK, now)
  const snapshot = await backend.refresh()
  const runtime = new HttpRuntimePort(client)
  // One port answers both sides of D15: the capability probe and the transcription.
  const transcription = options.transcription === true ? new HttpTranscriptionPort(client, { now }) : null
  const deps: DesktopDeps = {
    runtime,
    secrets: new HttpSecretsPort(client),
    backend,
    account: snapshot.account,
    entitlement: snapshot.entitlement,
    connectivity: snapshot.connectivity,
    bots: snapshot.bots,
    threads: snapshot.threads,
    routines: [...(snapshot.routines ?? [])],
    liveSteps: snapshot.liveSteps,
    plugins: [],
    pairing: new HttpPairingClient(client),
    settings: new HttpSettingsClient(client),
    now,
    openExternal: options.openExternal ?? ((url) => globalThis.open(url, '_blank', 'noopener,noreferrer')),
    ...(transcription === null
      ? {}
      : {
          voice: {
            transcription,
            availability: transcription,
            createCapture: () => createMediaRecorderCapture(),
          },
        }),
  }
  return { deps, backend, links: backend.links }
}

const DEFAULT_LINKS_FALLBACK: LinkConfig = {
  website: 'https://h1bot.app',
  pricing: 'https://h1bot.app/pricing',
  download: 'https://h1bot.app/download',
  account: 'https://h1bot.app/account',
  computers: 'https://h1bot.app/account/computers',
  pairing: 'https://h1bot.app/device',
}

function safely(read: () => unknown): unknown {
  try {
    return read()
  } catch {
    return null
  }
}

/**
 * The desktop shell exposes the running server on the renderer global. Only a
 * loopback URL with a plausible launch token is accepted; anything else means
 * there is no local service (never a mock workspace).
 *
 * The live getter is preferred over the global the preload captured: after a
 * crash the supervisor replaces the server on a new port, and the global still
 * names the dead one until the window reloads.
 */
export function readInjectedServer(value?: unknown): LocalApiTarget | null {
  // The desktop shell injects this exact global name; it is part of the bridge contract.
  // oxlint-disable-next-line eslint/no-underscore-dangle
  const injected = (globalThis as { __H1BOT_LOCAL_SERVER__?: unknown }).__H1BOT_LOCAL_SERVER__
  const fromBridge = (globalThis as {
    h1bot?: { localServer?: (() => unknown) | { get?: () => unknown } }
  }).h1bot?.localServer
  const live =
    typeof fromBridge === 'function'
      ? safely(fromBridge)
      : typeof fromBridge?.get === 'function'
        ? safely(fromBridge.get.bind(fromBridge))
        : null
  const candidate = value ?? live ?? injected
  if (typeof candidate !== 'object' || candidate === null) return null
  const record = candidate as { url?: unknown; token?: unknown }
  if (typeof record.url !== 'string' || typeof record.token !== 'string') return null
  let parsed: URL
  try {
    parsed = new URL(record.url)
  } catch {
    return null
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
  if (!loopback) return null
  if (parsed.protocol !== 'http:') return null
  if (record.token.length < 16) return null
  return { url: record.url.replace(/\/+$/, ''), token: record.token }
}

/** Pairing codes are part of the live deps; re-exported for tests and the app. */
export type { PairingCode }
