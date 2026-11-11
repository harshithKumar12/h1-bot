import type { ApprovalId, BotId, RunId, StepId, TaskId } from '../types/ids.js'
import type { RiskTier } from './policy.js'

/**
 * Lifecycle of one durable approval (HX2/HX4).
 * `escalated` is still open: it means the first human did not answer in time
 * and a second channel/person was asked. It never means "approved".
 */
export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'escalated',
] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

export interface ApprovalCreateInput {
  readonly taskId: TaskId
  readonly botId: BotId
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly todoId?: string
  readonly tool: string
  /** Redacted full arguments; the raw values live only in the execution layer. */
  readonly args: unknown
  readonly argsHash: string
  readonly tier: RiskTier
  readonly riskSummary: string
  readonly proposedOutcome: string
  readonly reason: string
  readonly mandatory: boolean
  readonly createdAt: number
  readonly expiresAt: number
  /** Stable key so a retry/resume never creates a second request. */
  readonly idempotencyKey: string
  /** Groups the pre-flight requests asked at task start. */
  readonly bundleId?: string
}

/**
 * The durable request. It is the record a human sees and the record the runner
 * reads after a restart; nothing about it depends on a live process.
 */
export interface ApprovalRequestRecord {
  readonly id: ApprovalId
  readonly taskId: TaskId
  readonly botId: BotId
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly todoId?: string
  readonly tool: string
  readonly args: unknown
  readonly argsHash: string
  readonly tier: RiskTier
  readonly riskSummary: string
  readonly proposedOutcome: string
  readonly reason: string
  readonly status: ApprovalStatus
  readonly mandatory: boolean
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt?: number
  readonly decidedBy?: string
  readonly escalationLevel: number
  readonly escalatedAt?: number
  readonly idempotencyKey: string
  readonly bundleId?: string
}

/**
 * A scoped, single-use capability minted only after a human says yes (HX7).
 * It names the run, step, tool and exact arguments it authorises, plus who
 * approved it and when it dies. `signature` is an HMAC over those fields.
 */
export interface ScopedApprovalToken {
  readonly runId: RunId
  readonly stepId: StepId
  readonly tool: string
  readonly argsHash: string
  readonly expiresAt: number
  readonly approver: string
  readonly signature: string
}

export interface ApprovalDecision {
  readonly requestId: ApprovalId
  readonly outcome: 'approved' | 'rejected'
  readonly decidedBy: string
  readonly decidedAt: number
  readonly reason?: string
  /** Present only for `approved`. */
  readonly token?: ScopedApprovalToken
}

export interface ApprovalFilter {
  readonly taskId?: TaskId
  readonly botId?: BotId
  readonly runId?: RunId
  readonly status?: ApprovalStatus
  readonly bundleId?: string
}

/**
 * Durable approval surface (HX2/HX4/HX7).
 *
 * `create` and `resolve` are cheap persistence operations. They never wait for
 * a human and never hold a promise, socket or thread open.
 */
export interface ApprovalPort {
  create(input: ApprovalCreateInput): Promise<ApprovalRequestRecord>
  resolve(requestId: ApprovalId, outcome: 'approved' | 'rejected', decidedBy: string, reason?: string): Promise<ApprovalDecision>
  list(filter?: ApprovalFilter): Promise<readonly ApprovalRequestRecord[]>
  get(requestId: ApprovalId): Promise<ApprovalRequestRecord | null>
  /** Expire everything past `now`; returns the newly expired requests. */
  expire(now: number, filter?: ApprovalFilter): Promise<readonly ApprovalRequestRecord[]>
  /** Bump the escalation level and record why. Never approves. */
  escalate(requestId: ApprovalId, reason: string): Promise<ApprovalRequestRecord>
}

