import type { ApprovalId, BotId, PermissionDecision, TaskId } from '@h1bot/contracts'

/** Host platform used for path, shell and credential-store rules. */
export type PlatformName = 'win32' | 'darwin' | 'linux'

/**
 * What a tool can do, independent of who calls it. Category drives the
 * permission matrix; risk drives approval requirements.
 */
export type ToolCategory =
  | 'read'
  | 'write'
  | 'delete'
  | 'shell'
  | 'network'
  | 'browser'
  | 'computer'
  | 'unknown'

export type ToolRisk = 'low' | 'medium' | 'high' | 'critical'

export interface ToolProfile {
  /** Canonical tool name (lower-case). */
  readonly name: string
  readonly aliases?: readonly string[]
  readonly category: ToolCategory
  readonly risk: ToolRisk
  readonly mutatesWorkspace: boolean
  /** A human must approve every single call; "always approve" flags are refused. */
  readonly mandatoryApproval: boolean
  /** Input fields that hold workspace paths and must stay inside the workspace. */
  readonly pathFields: readonly string[]
  readonly timeoutMs: number
}

export interface PermissionEvaluation {
  readonly decision: PermissionDecision
  readonly category: ToolCategory
  readonly risk: ToolRisk
  /** Stable reason codes (see `explainReason`), safe for logs and the UI. */
  readonly reasons: readonly string[]
  /** No blanket approval is possible, even if the human clicks "always". */
  readonly mandatoryApproval: boolean
  readonly profile: ToolProfile | null
}

/** Redacted audit trail entry. Never holds tool input or output. */
export interface ToolAuditEntry {
  readonly at: number
  readonly taskId: TaskId
  readonly botId: BotId
  readonly tool: string
  readonly category: ToolCategory
  readonly decision: PermissionDecision
  readonly reasons: readonly string[]
  readonly approvalId?: ApprovalId
  readonly ok: boolean
  readonly errorCode?: string
  readonly durationMs: number
}

export const RISK_ORDER: Readonly<Record<ToolRisk, number>> = Object.freeze({
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
})
