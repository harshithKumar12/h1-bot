import type {
  ApprovalOutcome,
  BrowserAction,
  Entitlement,
  ModelRef,
  PermissionLevel,
  RuntimePort,
  SecretsPort,
} from '@h1bot/contracts'
import type { PairingClient } from './pairing-client'
import type { HarnessClientPort, HarnessPreviewVariant } from './harness'
import type { MemoryClient } from './memory'
import type { VoiceInput } from './transcription'

/**
 * Renderer-local view models. Bots, threads, routines and the account are not
 * part of the frozen contracts yet: S4/S7 own their durable storage. Until
 * those land the renderer fills them from `mock-workspace.ts`, which is marked
 * as a mock everywhere it is used. Tasks, approvals and secrets always go
 * through the real frozen ports (`RuntimePort`, `SecretsPort`).
 */

export type BotStatus = 'running' | 'needs_you' | 'paused' | 'idle'

export type AvatarTint = 'sky' | 'pink' | 'mint' | 'amber'

export interface AttachmentRecord {
  readonly id: string
  readonly name: string
  readonly kind: 'file' | 'image' | 'folder'
  readonly sizeLabel?: string
}

export interface ChatMessage {
  readonly kind: 'message'
  readonly id: string
  readonly role: 'user' | 'agent'
  readonly text: string
  readonly ts: number
  readonly attachments: readonly AttachmentRecord[]
}

export interface ToolRow {
  readonly kind: 'tool'
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly detail: string
  readonly durationMs?: number
  readonly ts: number
}

export interface CheckpointRow {
  readonly kind: 'checkpoint'
  readonly id: string
  readonly label: string
  readonly ts: number
}

export interface ApprovalRow {
  readonly kind: 'approval'
  readonly id: string
  readonly requestId: string
  readonly taskId: string
  readonly operation: string
  readonly workspaceDir: string
  readonly reason: string
  readonly ts: number
  readonly decidedAt?: number
  readonly outcome?: ApprovalOutcome
  /** The ask timed out or was superseded by the task moving on. */
  readonly expired?: boolean
  readonly expiresAt?: number
}

export type ThreadItem = ChatMessage | ToolRow | CheckpointRow | ApprovalRow

export interface BotRecord {
  readonly id: string
  readonly name: string
  readonly initials: string
  readonly tint: AvatarTint
  readonly status: BotStatus
  readonly lastActivity: string
  readonly lastActivityAt: number
  readonly unread: number
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
  readonly standingInstructions: string
  /** Creation time when known; the local server lists bots oldest-first. */
  readonly createdAt?: number
  /** Durable task backing this bot's current run, when there is one. */
  readonly taskId?: string
}

export interface RoutineRecord {
  readonly id: string
  readonly botId: string
  readonly name: string
  readonly cadence: string
  readonly nextRun: string
  readonly state: 'scheduled' | 'paused'
}

export interface AccountRecord {
  readonly email: string
  readonly name: string
  readonly initials: string
  readonly computers: number
}

export interface LiveStep {
  readonly id: string
  readonly label: string
  readonly done: boolean
}

export interface PluginRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly enabled: boolean
}

/**
 * Non-secret settings the runtime owns in its own database. The model API key is
 * never part of this view: `hasKey` only says whether one is saved.
 */
export interface ModelSettingsView {
  readonly modelEndpoint: string | null
  readonly model: ModelRef | null
  readonly hasKey: boolean
}

/** Patch accepted by `PATCH /api/settings`; `null` clears a value. */
export interface SettingsPatch {
  readonly modelEndpoint?: string | null
  readonly model?: ModelRef | null
  readonly permissionLevel?: PermissionLevel | null
}

/** The answer to `POST /api/settings/test`; never contains the key. */
export interface ConnectionTestResult {
  readonly ok: boolean
  readonly message: string
}

/**
 * Model settings live in the local server, not in browser storage: the endpoint
 * and model name persist across relaunches and the key is only ever held by the
 * OS credential store behind `SecretsPort`.
 */
export interface SettingsClient {
  read(): Promise<ModelSettingsView>
  save(patch: SettingsPatch): Promise<ModelSettingsView>
  /** One real request to the endpoint, so a broken setup is caught before a task. */
  test(values?: { readonly modelEndpoint?: string; readonly model?: ModelRef }): Promise<ConnectionTestResult>
}

/** Connectivity mirrors the signed-lease terms the UI must be honest about (B8). */
export interface Connectivity {
  readonly online: boolean
  /** When the cached lease stops being valid; null when not applicable. */
  readonly leaseExpiresAt: number | null
}

/** What the local server returns for a bot create/update. */
export interface BotDraftInput {
  readonly name: string
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly standingInstructions: string
  readonly model?: ModelRef
}

/** Everything the workspace needs to rebuild itself from the local server. */
export interface DesktopSnapshot {
  readonly account: AccountRecord
  readonly entitlement: Entitlement
  readonly connectivity: Connectivity
  readonly bots: BotRecord[]
  readonly threads: Record<string, ThreadItem[]>
  readonly liveSteps: Record<string, LiveStep[]>
  /** Automation trigger rows; present only when the plan includes automation. */
  readonly routines?: RoutineRecord[]
}

/**
 * Work-panel views. They are declared here rather than imported from the
 * bridge so `data/types.ts` never imports `bridge/live.ts` (which imports this
 * file). The shapes stay structurally compatible with the bridge's view types.
 */
export interface CheckpointSummary {
  readonly id: string
  readonly label?: string
  readonly stepId?: string
  readonly createdAt: number
  readonly hasSnapshot: boolean
  readonly files?: number
  readonly bytes?: number
}

export type CheckpointFileStatus = 'added' | 'modified' | 'removed'

export interface CheckpointFileChange {
  readonly path: string
  readonly status: CheckpointFileStatus
  readonly beforeBytes: number | null
  readonly afterBytes: number | null
}

export interface CheckpointDiff {
  readonly checkpointId: string
  readonly files: readonly CheckpointFileChange[]
  readonly truncated: boolean
}

export interface CheckpointRevert {
  readonly restored: readonly string[]
  readonly removed: readonly string[]
}

export interface TriggerSummary {
  readonly id: string
  readonly kind: string
  readonly enabled: boolean
}

export interface WorkflowSummary {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
}

export interface McpServerSummary {
  readonly id: string
  readonly tools: readonly { readonly name: string }[]
  readonly info?: { readonly name: string }
}

export type WorkspaceEntryType = 'file' | 'directory' | 'symlink' | 'other'

/** One row of the bot's read-only workspace tree (Review → All files). */
export interface WorkspaceTreeEntry {
  /** Path relative to the workspace root, using forward slashes. */
  readonly path: string
  readonly name: string
  readonly type: WorkspaceEntryType
  readonly size: number
  readonly mtimeMs: number
  /** 0 for a direct child of the requested folder. */
  readonly depth: number
}

export interface WorkspaceTree {
  readonly path: string
  readonly entries: readonly WorkspaceTreeEntry[]
  readonly truncated: boolean
}

export interface BrowserTakeoverHolderRecord {
  readonly id: string
  readonly kind: 'user' | 'agent'
  readonly label?: string
}

export interface BrowserTakeoverRecord {
  readonly sessionId: string
  readonly holder: BrowserTakeoverHolderRecord
  readonly since: number
}

export interface BrowserElementRecord {
  readonly ref: string
  readonly role: string
  readonly name?: string
  readonly tag?: string
}

export interface BrowserSnapshotRecord {
  readonly sessionId: string
  readonly url: string
  readonly title: string
  readonly text: string
  readonly elements: readonly BrowserElementRecord[]
  readonly at: number
}

export interface BrowserSessionRecord {
  readonly sessionId: string
  readonly botId: string
  readonly url: string
  readonly title: string
  readonly startedAt: number
  readonly headless: boolean
  readonly processId: number | null
  readonly takeover: BrowserTakeoverRecord | null
  readonly snapshot: BrowserSnapshotRecord | null
}

export interface BrowserStatusRecord {
  readonly enabled: boolean
  readonly session: BrowserSessionRecord | null
}

export interface BrowserFrameRecord {
  readonly sessionId: string
  readonly mimeType: 'image/png'
  readonly data: string
  readonly byteLength: number
  readonly url: string
  readonly title: string
  readonly at: number
}

export interface BrowserScreenshotRecord {
  readonly sessionId: string
  readonly mimeType: 'image/png'
  readonly data: string
  readonly byteLength: number
  readonly at: number
}

/**
 * Optional live backend. `mock-workspace.ts` leaves it undefined; the local
 * server bridge supplies it so bot CRUD and threads persist. All new work is
 * gated by the entitlement checks before it reaches the runtime (A7).
 */
export interface DesktopBackend {  refresh(): Promise<DesktopSnapshot>
  createBot(input: BotDraftInput): Promise<BotRecord>
  updateBot(botId: string, input: BotDraftInput): Promise<BotRecord>
  deleteBot(botId: string): Promise<void>
  canCreateBot(): Promise<boolean>
  canStartTask(): Promise<boolean>
  /** Pause/resume one automation trigger (X1). */
  setRoutineState(routineId: string, state: 'scheduled' | 'paused'): Promise<RoutineRecord>
  /** Secret-free diagnostics bundle for support (V4). */
  exportDiagnostics(): Promise<Record<string, unknown>>
  /** Live runtime events, already filtered down to what the workspace needs. */
  subscribe(listener: (event: { readonly botId: string; readonly taskId: string }) => void): () => void
  /** Review tab: checkpoints recorded for a task (L6 route). */
  listCheckpoints?(taskId: string): Promise<CheckpointSummary[]>
  /** Review tab: the file changes one checkpoint recorded. */
  checkpointDiff?(taskId: string, checkpointId: string): Promise<CheckpointDiff>
  /** Review tab: restore a checkpoint; callers confirm before this runs. */
  revertCheckpoint?(taskId: string, checkpointId: string): Promise<CheckpointRevert>
  /** Automation tab: trigger rows (L6 route). */
  listTriggers?(): Promise<TriggerSummary[]>
  /** Automation tab: workflow definitions (L6 route). */
  listWorkflows?(): Promise<WorkflowSummary[]>
  /** Automation tab: connected MCP servers (L6 route). */
  listMcpServers?(): Promise<McpServerSummary[]>
  /** Review → All files: the bot's read-only workspace tree (L6 route). */
  workspaceTree?(botId: string, query?: { readonly path?: string; readonly depth?: number }): Promise<WorkspaceTree>
  /**
   * Memory tab (M1/FB8). Absent in the mock; the live bridge supplies it, and
   * the tab itself appears only when `status()` answers with the flag on.
   */
  memory?: MemoryClient
  /** Browser tab (FB7): is the driver on, and is this bot's session running? */
  browserStatus?(botId: string): Promise<BrowserStatusRecord>
  /** Browser tab: launch the bot's isolated browser and return its first page. */
  browserOpen?(botId: string, url?: string): Promise<BrowserSessionRecord>
  /** Browser tab: one classified action; an ask may wait on a human approval. */
  browserAct?(
    botId: string,
    action: BrowserAction,
    actor?: 'agent' | 'user',
  ): Promise<{ readonly session: BrowserSessionRecord; readonly snapshot: BrowserSnapshotRecord }>
  browserScreenshot?(botId: string): Promise<BrowserScreenshotRecord>
  /** Human take-over: the bot's actions are refused until it is handed back. */
  browserBeginTakeover?(botId: string, holder?: BrowserTakeoverHolderRecord): Promise<BrowserTakeoverRecord>
  browserEndTakeover?(botId: string, holder?: BrowserTakeoverHolderRecord): Promise<void>
  browserClose?(botId: string): Promise<void>
  /** Live frames over SSE; returns a synchronous unsubscribe. */
  subscribeBrowser?(
    botId: string,
    listener: (frame: BrowserFrameRecord) => void,
    onError?: (error: unknown) => void,
  ): () => void
}

export interface DesktopDeps {
  runtime: RuntimePort
  secrets: SecretsPort
  /** Present only when the renderer is wired to a real local server. */
  backend?: DesktopBackend
  account: AccountRecord
  entitlement: Entitlement
  connectivity: Connectivity
  bots: BotRecord[]
  threads: Record<string, ThreadItem[]>
  routines: RoutineRecord[]
  liveSteps: Record<string, LiveStep[]>
  plugins: PluginRecord[]
  /** Device pairing codes, from `POST /devices/pairing-codes`. */
  pairing: PairingClient
  /** Endpoint, model name and "is a key saved" — owned by the local server. */
  settings: SettingsClient
  /** Harness routes (approvals, budget, take-over); absent in the mock preview. */
  harness?: HarnessClientPort
  /**
   * Push-to-talk (D15). Absent unless `VITE_H1BOT_TRANSCRIPTION` is set and a
   * live local server is attached; the composer then renders exactly as before.
   */
  voice?: VoiceInput
  /**
   * Dev-only: `?preview=harness*` attaches fixture harness routes and opens the
   * panel on launch so a screenshot can capture it. Never set by a live launch.
   */
  harnessPreview?: HarnessPreviewVariant
  /** Injected clock so relative times are deterministic in tests. */
  now: () => number
  /** Opens billing/account pages in the system browser. Desktop never shows prices. */
  openExternal: (url: string) => void
}

/**
 * Neutral model reference. H1bot ships with no provider brand and no default
 * model: the user points an endpoint at their own key in Settings. An empty
 * `model` means nothing is configured yet.
 */
export const DEFAULT_MODEL: ModelRef = {
  provider: 'openai-compatible',
  model: '',
}

/** The runtime's placeholder for "no model configured" on a bot row. */
export const UNCONFIGURED_MODEL_ID = 'unconfigured'

/** True when a model reference names a real model the user configured. */
export function isModelConfigured(model: ModelRef | null | undefined): boolean {
  if (model === null || model === undefined) return false
  const name = model.model.trim()
  return name !== '' && name !== UNCONFIGURED_MODEL_ID
}

export const PERMISSION_LABELS: Readonly<Record<PermissionLevel, string>> = {
  read_only: 'Read only',
  workspace_write: 'Workspace write',
  restricted_shell: 'Restricted shell',
}

/** Display label for a model reference. Never invents a model name. */
export function modelLabel(model: ModelRef): string {
  return isModelConfigured(model) ? model.model.trim() : 'Set up a model'
}
