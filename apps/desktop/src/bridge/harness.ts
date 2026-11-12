import type {
  ApprovalFilter,
  ApprovalOutcome,
  ApprovalRequestRecord,
  AutonomyLevel,
  BudgetLimits,
  BudgetUsage,
  NotificationMessage,
  SandboxInfo,
  StandingApprovalRef,
  TaskId,
} from '@h1bot/contracts'
import { LocalApiClient } from './http.js'

/**
 * Renderer-side client for the harness routes (WP-H).
 *
 * It only moves JSON: approvals, budgets, take-over and sandbox state all live
 * in the runtime's SQLite file, so closing the window and reopening it shows
 * exactly what the durable rows say. Nothing here keeps a decision pending in
 * memory; a parked task waits in `waiting_approval` until someone decides.
 */

export interface TakeOverLeaseView {
  readonly taskId: string
  readonly holder: string
  readonly acquiredAt: number
  readonly expiresAt: number
}

export type TakeOverDecisionView =
  | { readonly granted: true; readonly lease: TakeOverLeaseView }
  | { readonly granted: false; readonly holder: string; readonly expiresAt: number }

export interface TakeOverResultView {
  readonly decision: TakeOverDecisionView
  readonly task: { readonly id: string; readonly state: string } | null
}

export interface AuditRecordView {
  readonly id: string
  readonly taskId?: string
  readonly at: number
  readonly kind: string
  readonly [key: string]: unknown
}

export interface PolicyDecisionView {
  readonly taskId?: string
  readonly [key: string]: unknown
}

export interface BudgetView {
  readonly taskId: TaskId
  readonly usage: BudgetUsage
  readonly limits: BudgetLimits
}

export interface WhyAutoApprovedView {
  readonly decisions: readonly PolicyDecisionView[]
  readonly audit: readonly AuditRecordView[]
}

export interface ApprovalTickView {
  readonly notified: readonly ApprovalRequestRecord[]
  readonly reminders: readonly ApprovalRequestRecord[]
  readonly escalations: readonly ApprovalRequestRecord[]
  readonly expired: readonly ApprovalRequestRecord[]
}

export interface HarnessApprovalDecisionInput {
  readonly taskId: TaskId
  readonly requestId: string
  readonly outcome: ApprovalOutcome
  readonly decidedBy?: string
  readonly reason?: string
}

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value)
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

export class HttpHarnessClient {
  private readonly api: LocalApiClient

  constructor(api: LocalApiClient) {
    this.api = api
  }

  listApprovals(filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    return this.api.get(
      `/api/harness/approvals${query({
        taskId: filter.taskId,
        botId: filter.botId,
        status: filter.status,
      })}`,
    )
  }

  pendingApprovals(filter: { taskId?: TaskId; botId?: string } = {}): Promise<readonly ApprovalRequestRecord[]> {
    return this.api.get(
      `/api/harness/approvals/pending${query({ taskId: filter.taskId, botId: filter.botId })}`,
    )
  }

  getApproval(requestId: string): Promise<ApprovalRequestRecord> {
    return this.api.get(`/api/harness/approvals/${encodeURIComponent(requestId)}`)
  }

  decide(input: HarnessApprovalDecisionInput): Promise<ApprovalRequestRecord> {
    return this.api.post(`/api/harness/approvals/${encodeURIComponent(input.requestId)}/decide`, {
      taskId: input.taskId,
      outcome: input.outcome,
      ...(input.decidedBy === undefined ? {} : { decidedBy: input.decidedBy }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    })
  }

  /** Decide from a signed notification link; the server verifies the HMAC. */
  decideSigned(input: {
    taskId: TaskId
    requestId: string
    decision: Record<string, unknown>
    decidedBy?: string
    reason?: string
  }): Promise<ApprovalRequestRecord> {
    return this.api.post(
      `/api/harness/approvals/${encodeURIComponent(input.requestId)}/decide-signed`,
      {
        taskId: input.taskId,
        decision: input.decision,
        ...(input.decidedBy === undefined ? {} : { decidedBy: input.decidedBy }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    )
  }

  preflightBundle(
    taskId: TaskId,
    plan: readonly unknown[],
    options: Record<string, unknown> = {},
  ): Promise<{
    readonly asks: readonly unknown[]
    readonly requests: readonly ApprovalRequestRecord[]
    readonly bundleId?: string
  }> {
    return this.api.post('/api/harness/approvals/preflight', { taskId, plan, options })
  }

  /** One scheduler tick: notify, remind, escalate, expire. Never approves. */
  tick(now?: number): Promise<ApprovalTickView> {
    return this.api.post('/api/harness/tick', now === undefined ? {} : { now })
  }

  listInbox(): Promise<readonly NotificationMessage[]> {
    return this.api.get('/api/harness/inbox')
  }

  decideInbox(requestId: string, outcome: ApprovalOutcome, decidedBy: string): Promise<{ ok: true }> {
    return this.api.post(`/api/harness/inbox/${encodeURIComponent(requestId)}/decide`, {
      outcome,
      decidedBy,
    })
  }

  autonomy(botId: string): Promise<{ readonly botId: string; readonly autonomy: AutonomyLevel }> {
    return this.api.get(`/api/harness/autonomy${query({ botId })}`)
  }

  setAutonomy(botId: string, autonomy: AutonomyLevel): Promise<{ readonly botId: string; readonly autonomy: AutonomyLevel }> {
    return this.api.put('/api/harness/autonomy', { botId, autonomy })
  }

  standingApprovals(botId: string): Promise<readonly StandingApprovalRef[]> {
    return this.api.get(`/api/harness/standing-approvals${query({ botId })}`)
  }

  revokeStanding(
    botId: string,
    approvalId: string,
  ): Promise<{ readonly botId: string; readonly approvalId: string; readonly revoked: boolean }> {
    return this.api.post('/api/harness/standing-approvals/revoke', { botId, approvalId })
  }

  budget(taskId: TaskId): Promise<BudgetView> {
    return this.api.get(`/api/harness/budget${query({ taskId })}`)
  }

  beginTakeOver(input: { taskId: TaskId; by: string; ttlMs?: number }): Promise<TakeOverResultView> {
    return this.api.post('/api/harness/take-over/begin', {
      taskId: input.taskId,
      by: input.by,
      ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
    })
  }

  endTakeOver(input: { taskId: TaskId; by: string }): Promise<{ readonly taskId: string; readonly released: boolean }> {
    return this.api.post('/api/harness/take-over/end', input)
  }

  takeOver(taskId: TaskId): Promise<TakeOverLeaseView | null> {
    return this.api.get(`/api/harness/take-over${query({ taskId })}`)
  }

  sandbox(botId: string): Promise<readonly SandboxInfo[]> {
    return this.api.get(`/api/harness/sandbox${query({ botId })}`)
  }

  /** "Why was this auto-approved?" — policy decisions plus the audit trail. */
  whyAutoApproved(taskId: TaskId): Promise<WhyAutoApprovedView> {
    return this.api.get(`/api/harness/why${query({ taskId })}`)
  }
}
