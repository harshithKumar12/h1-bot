import type {
  ApprovalFilter,
  ApprovalOutcome,
  ApprovalRequestRecord,
  AutonomyLevel,
  BudgetLimits,
  BudgetUsage,
  NotificationChannel,
  NotificationKind,
  NotificationMessage,
  StandingApprovalRef,
  TaskId,
} from '@h1bot/contracts'

/**
 * Renderer-side view of the harness routes (WP-H).
 *
 * The methods mirror `HttpHarnessClient` structurally so the panel can be
 * rendered with a stub in tests and with the real client in the app. The
 * renderer never imports `bridge/harness.ts` from a component.
 */
export interface HarnessApprovalDecisionInput {
  readonly taskId: TaskId
  readonly requestId: string
  readonly outcome: ApprovalOutcome
  readonly decidedBy?: string
  readonly reason?: string
}

export interface HarnessAuditRecord {
  readonly id: string
  readonly taskId?: string
  readonly at: number
  readonly kind: string
  readonly [key: string]: unknown
}

export interface HarnessWhyView {
  /**
   * Policy decisions as the route serialises them. The view is deliberately
   * loose (`unknown`) because the HTTP shape is an indexed record; the UI
   * narrows each row before it renders anything.
   */
  readonly decisions: readonly unknown[]
  readonly audit: readonly HarnessAuditRecord[]
}

export interface HarnessBudgetView {
  readonly usage: BudgetUsage
  readonly limits: BudgetLimits
}

export interface HarnessTakeOverLease {
  readonly taskId: string
  readonly holder: string
  readonly acquiredAt: number
  readonly expiresAt: number
}

export type HarnessTakeOverDecision =
  | { readonly granted: true; readonly lease: HarnessTakeOverLease }
  | { readonly granted: false; readonly holder: string; readonly expiresAt: number }

export interface HarnessTakeOverResult {
  readonly decision: HarnessTakeOverDecision
  readonly task: { readonly id: string; readonly state: string } | null
}

export interface HarnessTickView {
  readonly notified: readonly ApprovalRequestRecord[]
  readonly reminders: readonly ApprovalRequestRecord[]
  readonly escalations: readonly ApprovalRequestRecord[]
  readonly expired: readonly ApprovalRequestRecord[]
}

/**
 * Dev-only states for the `?preview=harness*` screenshot switch: populated
 * rows, honest empty lists, or every route rejecting.
 */
export type HarnessPreviewVariant = 'rows' | 'empty' | 'error'

export interface HarnessClientPort {  listApprovals(filter?: ApprovalFilter): Promise<readonly ApprovalRequestRecord[]>
  decide(input: HarnessApprovalDecisionInput): Promise<ApprovalRequestRecord>
  tick(now?: number): Promise<HarnessTickView>
  listInbox(): Promise<readonly NotificationMessage[]>
  autonomy(botId: string): Promise<{ readonly botId: string; readonly autonomy: AutonomyLevel }>
  setAutonomy(
    botId: string,
    autonomy: AutonomyLevel,
  ): Promise<{ readonly botId: string; readonly autonomy: AutonomyLevel }>
  standingApprovals(botId: string): Promise<readonly StandingApprovalRef[]>
  revokeStanding(
    botId: string,
    approvalId: string,
  ): Promise<{ readonly botId: string; readonly approvalId: string; readonly revoked: boolean }>
  budget(taskId: TaskId): Promise<HarnessBudgetView>
  beginTakeOver(input: { taskId: TaskId; by: string; ttlMs?: number }): Promise<HarnessTakeOverResult>
  endTakeOver(input: { taskId: TaskId; by: string }): Promise<{ readonly taskId: string; readonly released: boolean }>
  takeOver(taskId: TaskId): Promise<HarnessTakeOverLease | null>
  whyAutoApproved(taskId: TaskId): Promise<HarnessWhyView>
}

/**
 * One row of the notification feed. The runtime keeps the delivery channel and
 * the outcome next to the message, so the renderer can show them without
 * inventing a value it was not given.
 */
export interface HarnessNotice {
  readonly id: string
  readonly kind: NotificationKind
  readonly title: string
  readonly detail?: string
  readonly channel: NotificationChannel
  readonly at: number
  readonly status: 'sent' | 'waiting' | 'failed'
  readonly requestId?: string
  readonly taskId?: string
}

export interface HarnessAutonomyEntry {
  readonly botId: string
  readonly botName: string
  readonly autonomy: AutonomyLevel
}

export interface HarnessData {
  readonly approvals: readonly ApprovalRequestRecord[]
  readonly taskApprovals: readonly ApprovalRequestRecord[]
  readonly autonomy: readonly HarnessAutonomyEntry[]
  readonly why: HarnessWhyView | null
  readonly standing: readonly StandingApprovalRef[]
  readonly inbox: readonly NotificationMessage[]
  readonly budget: HarnessBudgetView | null
  readonly lease: HarnessTakeOverLease | null
}
