import type { BotId, TaskId } from '../types/ids.js'
import type { ApprovalRequestRecord } from './approval.js'
import type { AutonomyLevel, RiskTier } from './policy.js'

/**
 * A child agent (HX13). It inherits the parent's workspace unless one is
 * given, may use only `allowedTools`, and can never exceed `maxRiskTier`.
 * `approvalOwner` is the human a child approval surfaces to.
 */
export interface DelegationSpec {
  readonly parentTaskId: TaskId
  readonly botId: BotId
  readonly goal: string
  readonly allowedTools: readonly string[]
  readonly maxRiskTier: Exclude<RiskTier, 'tier0'>
  readonly autonomy?: AutonomyLevel
  readonly workspaceDir?: string
  readonly instructions?: string
  /** Defaults to the parent's human. */
  readonly approvalOwner?: string
}

export interface DelegatedChild {
  readonly taskId: TaskId
  readonly parentTaskId: TaskId
  readonly botId: BotId
  readonly allowedTools: readonly string[]
  readonly maxRiskTier: RiskTier
  readonly approvalOwner: string
  readonly createdAt: number
}

export type DelegationWaitOutcome =
  | 'done'
  | 'failed'
  | 'waiting_approval'
  | 'cancelled'
  | 'timeout'

/**
 * Delegation surface. `spawn` starts a child run; the parent may `wait` or
 * continue. A child approval is listed here so the parent can surface it to
 * the same human, with the child's narrowed context.
 */
export interface DelegationPort {
  spawn(spec: DelegationSpec): Promise<DelegatedChild>
  children(parentTaskId: TaskId): Promise<readonly DelegatedChild[]>
  wait(childTaskId: TaskId, timeoutMs?: number): Promise<DelegationWaitOutcome>
  approvals(childTaskId: TaskId): Promise<readonly ApprovalRequestRecord[]>
}

