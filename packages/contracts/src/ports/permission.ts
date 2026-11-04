import type { ApprovalId, BotId, TaskId } from '../types/ids.js'

/** Per-bot permission level (checklist P2). */
export const PERMISSION_LEVELS = ['read_only', 'workspace_write', 'restricted_shell'] as const
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number]

/** A single tool invocation the agent wants to run. */
export interface ToolCall {
  readonly name: string
  readonly input: unknown
}

export interface PermissionContext {
  readonly botId: BotId
  readonly taskId: TaskId
  /** Absolute, normalized workspace root the call is bounded to. */
  readonly workspaceDir: string
  readonly level: PermissionLevel
}

export type PermissionDecision = 'allow' | 'deny' | 'ask'

/** Raised to a human when a call needs explicit approval (P4). */
export interface ApprovalRequest {
  readonly id: ApprovalId
  readonly taskId: TaskId
  readonly botId: BotId
  readonly toolCall: ToolCall
  readonly workspaceDir: string
  readonly reason: string
  readonly createdAt: number
}

export type ApprovalOutcome = 'approved' | 'rejected'

export interface ApprovalResult {
  readonly requestId: ApprovalId
  readonly outcome: ApprovalOutcome
  readonly decidedAt: number
}

/**
 * The permission engine sits in front of EVERY tool call (P6). `check` is the
 * synchronous-ish gate; `requestApproval` blocks on a human decision.
 */
export interface PermissionPort {
  check(context: PermissionContext, call: ToolCall): Promise<PermissionDecision>
  requestApproval(context: PermissionContext, call: ToolCall, reason: string): Promise<ApprovalResult>
}
