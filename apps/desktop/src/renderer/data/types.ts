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

export interface DesktopDeps {
  runtime: RuntimePort
  secrets: SecretsPort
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

export const DEFAULT_MODEL: ModelRef = {
  provider: 'deepseek',
  model: 'deepseek-v4.1-flash',
}

export const PERMISSION_LABELS: Readonly<Record<PermissionLevel, string>> = {
  read_only: 'Read only',
  workspace_write: 'Workspace write',
  restricted_shell: 'Restricted shell',
}

export function modelLabel(model: ModelRef): string {
  const provider = model.provider === 'deepseek' ? 'DeepSeek' : model.provider
  const name = model.model === 'deepseek-v4.1-flash' ? 'V4.1 Flash' : model.model
  return `${provider} ${name}`
}
