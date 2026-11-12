import type {
  ApprovalDecision,
  ApprovalRequestRecord,
  AskRequest,
  BotId,
  RunId,
  ScopedApprovalToken,
  StepId,
  TaskId,
} from '@h1bot/contracts'
import type { ApprovalDatabase, ApprovalSqlValue, DurableApprovalStore } from './store.js'
import { stableHash } from '../util.js'

/** Durable, versioned runner state for one task (`run_state`, HX1). */
export interface RunStateRecord {
  readonly taskId: TaskId
  readonly version: number
  readonly pauseReason?: string
  readonly pausedAt?: number
  readonly resumedAt?: number
  readonly pendingApprovalId?: string
  readonly data: Record<string, unknown>
  readonly updatedAt: number
}

/** What `runTask` should do with a task parked in `waiting_approval`. */
export type ResumePlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending'; readonly approval: ApprovalRequestRecord }
  | {
      readonly kind: 'approved'
      readonly approval: ApprovalRequestRecord
      readonly token?: ScopedApprovalToken
    }
  | { readonly kind: 'rejected'; readonly approval: ApprovalRequestRecord }
  | { readonly kind: 'expired'; readonly approval: ApprovalRequestRecord }

/** Reminder/escalation policy for `sweep` (HX4). Never auto-approves. */
export interface ApprovalSweepPolicy {
  readonly reminderAfterMs?: number
  readonly escalateAfterMs?: number
  readonly maxEscalations?: number
}

export interface ApprovalSweepResult {
  readonly expired: readonly ApprovalRequestRecord[]
  readonly reminders: readonly ApprovalRequestRecord[]
  readonly escalations: readonly ApprovalRequestRecord[]
}

export interface ApprovalRequestInput {
  readonly taskId: TaskId
  readonly botId: BotId
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly todoId?: string
  readonly tool: string
  readonly args: unknown
  readonly argsHash: string
  readonly tier: ApprovalRequestRecord['tier']
  readonly riskSummary: string
  readonly proposedOutcome: string
  readonly reason: string
  readonly mandatory?: boolean
  /** Stable per call; a retry/resume with the same key never creates a row. */
  readonly idempotencyKey?: string
  readonly bundleId?: string
  readonly createdAt?: number
  readonly expiresAt?: number
  readonly ttlMs?: number
}

/** Context shared by every request in a pre-flight bundle (HX3). */
export interface ApprovalBundleContext {
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly todoId?: string
  readonly bundleId?: string
  readonly reason?: string
  readonly ttlMs?: number
}

export interface ApprovalServiceOptions {
  readonly store: DurableApprovalStore
  readonly db: ApprovalDatabase
  readonly now?: () => number
  /** How long a request stays open before it expires (fail closed). */
  readonly requestTtlMs?: number
  readonly sweeps?: ApprovalSweepPolicy
}

const DEFAULT_REQUEST_TTL_MS = 24 * 60 * 60_000
const DEFAULT_REMINDER_AFTER_MS = 30 * 60_000
const DEFAULT_ESCALATE_AFTER_MS = 2 * 60 * 60_000
const DEFAULT_MAX_ESCALATIONS = 2

interface RunStateRow {
  readonly task_id: string
  readonly version: number
  readonly pause_reason: string | null
  readonly paused_at: number | null
  readonly resumed_at: number | null
  readonly pending_approval_id: string | null
  readonly data: string
  readonly updated_at: number
}

function parseData(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function mapRunState(row: RunStateRow): RunStateRecord {
  return {
    taskId: row.task_id,
    version: row.version,
    ...(row.pause_reason === null ? {} : { pauseReason: row.pause_reason }),
    ...(row.paused_at === null ? {} : { pausedAt: row.paused_at }),
    ...(row.resumed_at === null ? {} : { resumedAt: row.resumed_at }),
    ...(row.pending_approval_id === null ? {} : { pendingApprovalId: row.pending_approval_id }),
    data: parseData(row.data),
    updatedAt: row.updated_at,
  }
}

/**
 * Approval lifecycle on top of `DurableApprovalStore` (HX1/HX3/HX4):
 * requests and bundles, the versioned pause/resume run state, the timeout
 * sweep and the resume plan. It never waits and never approves anything.
 */
export class ApprovalService {
  private readonly store: DurableApprovalStore
  private readonly db: ApprovalDatabase
  private readonly now: () => number
  private readonly requestTtlMs: number
  private readonly reminderAfterMs: number
  private readonly escalateAfterMs: number
  private readonly maxEscalations: number

  constructor(options: ApprovalServiceOptions) {
    this.store = options.store
    this.db = options.db
    this.now = options.now ?? Date.now
    this.requestTtlMs = options.requestTtlMs ?? DEFAULT_REQUEST_TTL_MS
    this.reminderAfterMs = options.sweeps?.reminderAfterMs ?? DEFAULT_REMINDER_AFTER_MS
    this.escalateAfterMs = options.sweeps?.escalateAfterMs ?? DEFAULT_ESCALATE_AFTER_MS
    this.maxEscalations = options.sweeps?.maxEscalations ?? DEFAULT_MAX_ESCALATIONS
  }

  /** One durable request. Idempotent on `(taskId, idempotencyKey)` (HX1). */
  async request(input: ApprovalRequestInput): Promise<ApprovalRequestRecord> {
    const createdAt = input.createdAt ?? this.now()
    const expiresAt = input.expiresAt ?? createdAt + (input.ttlMs ?? this.requestTtlMs)
    return this.store.create({
      taskId: input.taskId,
      botId: input.botId,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.stepId === undefined ? {} : { stepId: input.stepId }),
      ...(input.todoId === undefined ? {} : { todoId: input.todoId }),
      tool: input.tool,
      args: input.args,
      argsHash: input.argsHash,
      tier: input.tier,
      riskSummary: input.riskSummary,
      proposedOutcome: input.proposedOutcome,
      reason: input.reason,
      mandatory: input.mandatory ?? false,
      createdAt,
      expiresAt,
      idempotencyKey:
        input.idempotencyKey ??
        `${input.taskId}:${input.stepId ?? 'task'}:${input.tool}:${input.argsHash}`,
      ...(input.bundleId === undefined ? {} : { bundleId: input.bundleId }),
    })
  }

  /**
   * Pre-flight bundle (HX3): one `bundle_id`, one row per Ask. The bundle id and
   * every key are derived from the asks, so a retried pre-flight adds nothing.
   */
  async requestBundle(
    taskId: TaskId,
    botId: BotId,
    asks: readonly AskRequest[],
    ctx: ApprovalBundleContext = {},
  ): Promise<readonly ApprovalRequestRecord[]> {
    if (asks.length === 0) return []
    const bundleId =
      ctx.bundleId ??
      `bundle_${stableHash(`${taskId}:${asks.map((ask) => `${ask.tool}:${ask.argsHash}`).join('|')}`)}`
    const createdAt = this.now()
    const records: ApprovalRequestRecord[] = []
    for (const [index, ask] of asks.entries()) {
      records.push(
        await this.request({
          taskId,
          botId,
          ...(ctx.runId === undefined ? {} : { runId: ctx.runId }),
          ...(ctx.stepId === undefined ? {} : { stepId: ctx.stepId }),
          ...(ctx.todoId === undefined ? {} : { todoId: ctx.todoId }),
          tool: ask.tool,
          args: null,
          argsHash: ask.argsHash,
          tier: ask.tier,
          riskSummary: ask.riskSummary,
          proposedOutcome: ask.proposedOutcome,
          reason: ctx.reason ?? ask.reason,
          mandatory: ask.mandatory,
          idempotencyKey: `${taskId}:bundle:${bundleId}:${index}:${ask.tool}:${ask.argsHash}`,
          bundleId,
          createdAt,
          ...(ctx.ttlMs === undefined ? {} : { ttlMs: ctx.ttlMs }),
        }),
      )
    }
    return records
  }

  /** Records the decision and the token; performs no state transition. */
  async decide(
    requestId: string,
    outcome: 'approved' | 'rejected',
    decidedBy: string,
    reason?: string,
  ): Promise<ApprovalDecision> {
    return this.store.resolve(requestId, outcome, decidedBy, reason)
  }

  /**
   * Version-bumps `run_state` and points it at the pending approval. Repeated
   * calls for the same approval are a no-op, so a retried step does not inflate
   * the version.
   */
  pause(taskId: TaskId, approvalId: string, reason: string, now = this.now()): RunStateRecord {
    const current = this.getRunState(taskId)
    if (current?.pendingApprovalId === approvalId && current.pauseReason === reason) return current
    const version = (current?.version ?? 0) + 1
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO run_state (task_id, version, pause_reason, paused_at, resumed_at, pending_approval_id, data, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           version = excluded.version,
           pause_reason = excluded.pause_reason,
           paused_at = excluded.paused_at,
           pending_approval_id = excluded.pending_approval_id,
           updated_at = excluded.updated_at`,
        [taskId, version, reason, now, current?.resumedAt ?? null, approvalId, JSON.stringify(current?.data ?? {}), now],
      )
    })
    return this.requireRunState(taskId)
  }

  /** Version-bumps `run_state`, clearing the pause so a resume is auditable. */
  resume(taskId: TaskId, now = this.now()): RunStateRecord {
    const current = this.getRunState(taskId)
    const version = (current?.version ?? 0) + 1
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO run_state (task_id, version, pause_reason, paused_at, resumed_at, pending_approval_id, data, updated_at)
         VALUES (?, ?, NULL, NULL, ?, NULL, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           version = excluded.version,
           pause_reason = NULL,
           paused_at = NULL,
           resumed_at = excluded.resumed_at,
           pending_approval_id = NULL,
           updated_at = excluded.updated_at`,
        [taskId, version, now, JSON.stringify(current?.data ?? {}), now],
      )
    })
    return this.requireRunState(taskId)
  }

  getRunState(taskId: TaskId): RunStateRecord | null {
    const row = this.db.get<RunStateRow>('SELECT * FROM run_state WHERE task_id = ?', [taskId])
    return row ? mapRunState(row) : null
  }

  /**
   * Expires what timed out, then reminds and escalates what is still open.
   * Follows the configured policy and never approves.
   */
  async sweep(now = this.now()): Promise<ApprovalSweepResult> {
    const expired = await this.store.expire(now)
    const open = (await this.store.list()).filter(
      (request) => request.status === 'pending' || request.status === 'escalated',
    )

    const reminders: ApprovalRequestRecord[] = []
    const escalations: ApprovalRequestRecord[] = []
    for (const request of open) {
      const age = now - request.createdAt
      if (
        request.status === 'pending' &&
        age >= this.reminderAfterMs &&
        !this.wasReminded(request.id, request.escalationLevel)
      ) {
        this.markReminded(request.id, request.escalationLevel, now)
        reminders.push(request)
      }
      const dueSince = request.escalationLevel === 0 ? request.createdAt : (request.escalatedAt ?? request.createdAt)
      if (
        request.escalationLevel < this.maxEscalations &&
        now - dueSince >= this.escalateAfterMs
      ) {
        const minutes = Math.max(1, Math.round((now - request.createdAt) / 60_000))
        escalations.push(
          await this.store.escalate(request.id, `no decision after ${minutes} minute(s)`),
        )
      }
    }

    return { expired, reminders, escalations }
  }

  /**
   * Reads `run_state` plus the pending approval. `none` means the task is not
   * parked; every other kind tells the runner exactly what to do next.
   */
  async resumePlan(taskId: TaskId): Promise<ResumePlan> {
    const state = this.getRunState(taskId)
    if (!state?.pendingApprovalId) return { kind: 'none' }
    const approval = await this.store.get(state.pendingApprovalId)
    if (!approval) return { kind: 'none' }
    switch (approval.status) {
      case 'pending':
      case 'escalated':
        return { kind: 'pending', approval }
      case 'approved': {
        const token = this.store.getToken(approval.id)
        return { kind: 'approved', approval, ...(token === null ? {} : { token }) }
      }
      case 'rejected':
        return { kind: 'rejected', approval }
      case 'expired':
        return { kind: 'expired', approval }
      default:
        return { kind: 'none' }
    }
  }

  /** Clears a pause that no longer matters (cancel/pause), without resuming. */
  abandon(taskId: TaskId, now = this.now()): RunStateRecord {
    const current = this.getRunState(taskId)
    if (!current) return this.resume(taskId, now)
    this.db.tx(() => {
      this.db.run(
        `UPDATE run_state
         SET version = version + 1, pause_reason = NULL, paused_at = NULL,
             pending_approval_id = NULL, updated_at = ?
         WHERE task_id = ?`,
        [now, taskId],
      )
    })
    return this.requireRunState(taskId)
  }

  private requireRunState(taskId: string): RunStateRecord {
    const state = this.getRunState(taskId)
    if (!state) throw new Error(`run_state missing for ${taskId}`)
    return state
  }

  private wasReminded(requestId: string, level: number): boolean {
    // `bun:sqlite` yields `null` (not `undefined`) when no row matches.
    const row = this.db.get<{ value: string } | null>('SELECT value FROM settings WHERE key = ?', [
      `approval:reminded:${requestId}:${level}`,
    ])
    return row !== null && row !== undefined
  }

  private markReminded(requestId: string, level: number, now: number): void {
    const params: ApprovalSqlValue[] = [`approval:reminded:${requestId}:${level}`, String(now), now]
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        params,
      )
    })
  }
}
