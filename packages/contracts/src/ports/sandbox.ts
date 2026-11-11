import type { BotId } from '../types/ids.js'

export type SandboxState = 'created' | 'ready' | 'snapshotted' | 'destroyed'

/**
 * Per-bot isolated workspace (HX6). `egress` names the only way out: the
 * harness-controlled network tools. Path bounding is enforced here; stronger
 * isolation (containers/VMs) is a later backend behind the same port, not a
 * claim this implementation makes.
 */
export interface SandboxEgressPolicy {
  /** Hosts the harness network tools may reach. */
  readonly allowedHosts: readonly string[]
  /** Only 'harness-proxy' is implemented; the process has no raw socket path. */
  readonly mode: 'harness-proxy'
}

export interface SandboxSpec {
  readonly botId: BotId
  /** Parent directory that holds every bot sandbox. */
  readonly rootDir: string
  /** Optional fixed folder name; defaults to a stable per-bot name. */
  readonly name?: string
  readonly egress?: SandboxEgressPolicy
}

export interface SandboxInfo {
  readonly id: string
  readonly botId: BotId
  readonly workspaceDir: string
  readonly state: SandboxState
  readonly createdAt: number
  readonly egress: SandboxEgressPolicy
}

export interface SandboxSnapshot {
  readonly id: string
  readonly sandboxId: string
  readonly dir: string
  readonly createdAt: number
  readonly files: number
  readonly bytes: number
}

/**
 * create → use → snapshot/persist → destroy. `use` re-hydrates an existing
 * sandbox after a restart; `persist` flushes the workspace to disk so the next
 * process can `use` it again.
 */
export interface SandboxPort {
  create(spec: SandboxSpec): Promise<SandboxInfo>
  use(sandboxId: string): Promise<SandboxInfo>
  get(sandboxId: string): Promise<SandboxInfo | null>
  list(botId?: BotId): Promise<readonly SandboxInfo[]>
  snapshot(sandboxId: string, label?: string): Promise<SandboxSnapshot>
  persist(sandboxId: string): Promise<SandboxInfo>
  destroy(sandboxId: string): Promise<void>
}
