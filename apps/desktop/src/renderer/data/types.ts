import type {
  ApprovalOutcome,
  Entitlement,
  ModelRef,
  PermissionLevel,
  RuntimePort,
  SecretsPort,
} from '@h1bot/contracts'
import type { PairingClient } from './pairing-client'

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
 * Optional live backend. `mock-workspace.ts` leaves it undefined; the local
 * server bridge supplies it so bot CRUD and threads persist. All new work is
 * gated by the entitlement checks before it reaches the runtime (A7).
 */
export interface DesktopBackend {
  refresh(): Promise<DesktopSnapshot>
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

export const PERMISSION_LABELS: Readonly<Record<PermissionLevel, string>> = {
  read_only: 'Read only',
  workspace_write: 'Workspace write',
  restricted_shell: 'Restricted shell',
}

/** Display label for a model reference. Never invents a model name. */
export function modelLabel(model: ModelRef): string {
  const name = model.model.trim()
  return name === '' ? 'No model configured' : name
}
