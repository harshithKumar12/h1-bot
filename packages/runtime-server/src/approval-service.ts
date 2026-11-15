import {
  FatalError,
  type ApprovalFilter,
  type ApprovalOutcome,
  type ApprovalRequestRecord,
  type ApprovalInboxPort,
  type AskRequest,
  type AutonomyLevel,
  type NotificationMessage,
  type NotificationPort,
  type PolicyPlanStep,
  type PolicyPort,
  type TaskId,
} from '@h1bot/contracts'
import {
  ApprovalService as ApprovalLifecycle,
  DurableApprovalStore,
  approvalDatabase,
  type DurableRuntime,
  type RuntimeTask,
  type RunStateRecord,
  type ApprovalDatabase,
} from '@h1bot/runtime'
import {
  buildApprovalNotification,
  buildDecisionUrl,
  decisionOutcome,
  verifyDecisionRequest,
  type ApprovalNotificationKind,
  type DecisionAction,
  type DecisionVerification,
  type SignedDecision,
} from '../../notifier/src/index.js'

/**
 * The runtime owns the signing key: one per install, kept in the OS credential
 * store and exposed as `runtime.approvalSigningKey`. Both stores must sign and
 * verify with the same bytes, so this follows the runtime rather than reading a
 * second copy from the database (L11: the `settings` row is gone).
 */
const NOTIFIED_PREFIX = 'h1bot.notification.sent:'
const DEFAULT_DECISION_BASE_URL = 'https://approval.invalid/decide'

export interface ApprovalTickResult {
  /** Requests that received their first notification during this tick. */
  readonly notified: readonly ApprovalRequestRecord[]
  readonly reminders: readonly ApprovalRequestRecord[]
  readonly escalations: readonly ApprovalRequestRecord[]
  readonly expired: readonly ApprovalRequestRecord[]
}

export interface PreflightBundleOptions {
  readonly autonomy?: AutonomyLevel
  readonly runId?: string
  readonly stepId?: string
  readonly todoId?: string
  readonly bundleId?: string
  readonly reason?: string
  readonly ttlMs?: number
}

export interface PreflightBundleResult {
  readonly asks: readonly AskRequest[]
  readonly requests: readonly ApprovalRequestRecord[]
  readonly bundleId?: string
}

/**
 * The approval-link relay, seen from the scheduler. It registers a link for an
 * open request and owns retries; a failure here must never stop a tick, because
 * the local notification path is independent of email.
 */
export interface ApprovalRelayHook {
  sweep(open: readonly ApprovalRequestRecord[]): Promise<void>
}

export interface HarnessApprovalServiceOptions {
  readonly runtime: DurableRuntime
  /** Toast/webhook/email fan-out. Omit when only the inbox is used. */
  readonly notifications?: NotificationPort
  /** Local, offline-capable queue (HX3). Optional in tests and headless runs. */
  readonly inbox?: ApprovalInboxPort
  /** Policy used by `preflightBundle`; the runtime runs it in front of tools. */
  readonly policy?: PolicyPort
  readonly signingKey?: string
  readonly now?: () => number
  /** Signed decision links embedded in notifications. */
  readonly decisionUrl?: (requestId: string, action: DecisionAction) => string
  /** Defaults to `act_within_limits`, the runtime's own hard-coded value. */
  readonly autonomyFor?: (botId: string) => AutonomyLevel
}

function readSetting(db: ApprovalDatabase, key: string): string | null {
  const row = db.get<{ value: string } | null>('SELECT value FROM settings WHERE key = ?', [key])
  return row === null || row === undefined ? null : row.value
}

function writeSetting(db: ApprovalDatabase, key: string, value: string, now: number): void {
  db.tx(() => {
    db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now],
    )
  })
}

/**
 * Durable approval integration (WP-H).
 *
 * This is the seam the desktop talks to. It holds no promise and no socket:
 * every read comes from `approval_requests`, every decision goes through
 * `DurableRuntime.approve` (which mints the scoped token) and every scheduled
 * action is `tick(now)` — expire, remind, escalate, notify. It never approves
 * anything by itself.
 *
 * A second `DurableApprovalStore` is opened over the runtime's own database so
 * the pre-flight bundle and the token verifier share one table and one signing
 * key. Nothing here duplicates state.
 */
export class HarnessApprovalService {
  readonly store: DurableApprovalStore
  readonly signingKey: string
  private readonly runtime: DurableRuntime
  private readonly notifications?: NotificationPort
  private readonly inbox?: ApprovalInboxPort
  private readonly policy?: PolicyPort
  private readonly lifecycle: ApprovalLifecycle
  private readonly db: ApprovalDatabase
  private readonly now: () => number
  private readonly decisionUrlFor: (requestId: string, action: DecisionAction) => string
  private readonly autonomyFor: (botId: string) => AutonomyLevel
  /** Attached after boot (the relay needs this service); absent when the flag is off. */
  private relay: ApprovalRelayHook | null = null

  constructor(options: HarnessApprovalServiceOptions) {
    this.runtime = options.runtime
    this.notifications = options.notifications
    this.inbox = options.inbox
    this.policy = options.policy
    this.now = options.now ?? (() => Date.now())
    this.autonomyFor = options.autonomyFor ?? (() => 'act_within_limits')
    this.db = approvalDatabase(options.runtime.database)

    const key = options.signingKey ?? options.runtime.approvalSigningKey
    this.signingKey = key
    this.store = new DurableApprovalStore({ db: this.db, signingKey: key, now: this.now })
    this.lifecycle = new ApprovalLifecycle({ store: this.store, db: this.db, now: this.now })
    this.decisionUrlFor =
      options.decisionUrl ??
      ((requestId, action) =>
        buildDecisionUrl(
          DEFAULT_DECISION_BASE_URL,
          {
            requestId,
            action,
            // The link dies with the request; a minute of slack keeps a click
            // that lands between two ticks from looking expired.
            expiresAt: this.now() + 60 * 60_000,
          },
          key,
        ))
  }

  list(filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    return this.store.list(filter)
  }

  /** Open requests (`pending` or `escalated`), oldest first. */
  async pending(filter: { taskId?: TaskId; botId?: string } = {}): Promise<ApprovalRequestRecord[]> {
    const all = await this.store.list(filter)
    return all.filter((request) => request.status === 'pending' || request.status === 'escalated')
  }

  get(requestId: string): Promise<ApprovalRequestRecord | null> {
    return this.store.get(requestId)
  }

  getRunState(taskId: TaskId): RunStateRecord | null {
    return this.lifecycle.getRunState(taskId)
  }

  /**
   * Records a human decision. The runtime mints the scoped token and transitions
   * `waiting_approval -> running`; no token is minted for a rejection.
   */
  async decide(
    taskId: TaskId,
    requestId: string,
    outcome: ApprovalOutcome,
    decidedBy = 'human',
    reason?: string,
  ): Promise<ApprovalRequestRecord> {
    await this.runtime.approve(taskId, requestId, outcome, decidedBy, reason)
    return this.requireRequest(requestId)
  }

  /** Verifies the notifier's signed link; failures are values, never approvals. */
  verifyDecision(input: unknown): DecisionVerification {
    return verifyDecisionRequest(input, this.signingKey, this.now())
  }

  /**
   * Decision coming from an authenticated notification link. The HMAC, the
   * action vocabulary and the link expiry are all checked before anything is
   * resolved; an invalid link is an error, not a silent approval.
   */
  async decideSigned(
    taskId: TaskId,
    input: SignedDecision | Record<string, unknown>,
    decidedBy = 'notification',
    reason?: string,
  ): Promise<ApprovalRequestRecord> {
    const verified = this.verifyDecision(input)
    if (!verified.ok) {
      throw new FatalError(`Approval decision rejected (${verified.reason})`, {
        code: `approval_decision_${verified.reason}`,
      })
    }
    return this.decide(
      taskId,
      verified.payload.requestId,
      decisionOutcome(verified.payload.action),
      decidedBy,
      reason,
    )
  }

  /**
   * Pre-flight bundle (HX3): one dry run over the plan, then one durable row per
   * distinct Ask under a single `bundleId`. A retried pre-flight is idempotent.
   *
   * `runId`/`stepId` are only known once a step exists. Without them the rows
   * are still stored and shown, but an approval cannot mint a consumable token
   * (`approval_scope_missing`): the runtime raises its own request when the step
   * actually runs. This is reported as a WP-B integration gap.
   */
  async preflightBundle(
    taskId: TaskId,
    plan: readonly PolicyPlanStep[],
    options: PreflightBundleOptions = {},
  ): Promise<PreflightBundleResult> {
    const task = await this.requireTask(taskId)
    if (this.policy === undefined) {
      throw new FatalError('No policy is configured for the pre-flight bundle', {
        code: 'policy_unavailable',
      })
    }
    const asks = await this.policy.dryRun(plan, {
      botId: task.botId,
      taskId,
      workspaceDir: task.workspaceDir,
      permissionLevel: task.permissionLevel,
      autonomy: options.autonomy ?? this.autonomyFor(task.botId),
    })
    const requests = await this.lifecycle.requestBundle(taskId, task.botId, asks, {
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
      ...(options.todoId === undefined ? {} : { todoId: options.todoId }),
      ...(options.bundleId === undefined ? {} : { bundleId: options.bundleId }),
      ...(options.reason === undefined ? {} : { reason: options.reason }),
      ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    })
    const bundleId = requests.find((request) => request.bundleId !== undefined)?.bundleId
    return {
      asks,
      requests,
      ...(bundleId === undefined ? {} : { bundleId }),
    }
  }

  /**
   * One scheduler tick: notify new requests, then let the runtime expire,
   * remind and escalate. Expiry fails closed; nothing here auto-approves.
   */
  async tick(now = this.now()): Promise<ApprovalTickResult> {
    const open = await this.pending()
    const notified: ApprovalRequestRecord[] = []
    for (const request of open) {
      if (await this.notifyOnce(request, 'request', now)) notified.push(request)
    }

    const sweep = await this.runtime.sweepApprovals(now)
    const reminders: ApprovalRequestRecord[] = []
    for (const request of sweep.reminders) {
      if (await this.notifyOnce(request, 'reminder', now)) reminders.push(request)
    }
    const escalations: ApprovalRequestRecord[] = []
    for (const request of sweep.escalations) {
      if (await this.notifyOnce(request, 'escalation', now)) escalations.push(request)
    }
    if (this.relay !== null) {
      // Registration is idempotent and retried here, so a relay outage delays
      // the email instead of losing it. The hook never throws.
      await this.relay.sweep(open)
    }
    return { notified, reminders, escalations, expired: sweep.expired }
  }

  /** Connects the approval-link relay (null detaches it). */
  setRelay(hook: ApprovalRelayHook | null): void {
    this.relay = hook
  }

  /** Rejects every still-open request for a task; used by cancel and shutdown. */
  async rejectOpen(
    taskId: TaskId,
    decidedBy = 'cancelled',
    reason = 'abandoned',
  ): Promise<number> {
    const open = await this.pending({ taskId })
    let rejected = 0
    for (const request of open) {
      try {
        await this.runtime.approve(taskId, request.id, 'rejected', decidedBy, reason)
        rejected += 1
      } catch {
        // Already decided/expired between the read and the write.
      }
    }
    return rejected
  }

  /**
   * Durable cancel: the task moves to `cancelled` and its run state is
   * abandoned first, then every open request is closed as rejected. The
   * contracts have no `abandoned` status, so `rejected` + `decidedBy:
   * 'cancelled'` + reason `abandoned` is the recorded mapping.
   */
  async abandon(
    taskId: TaskId,
    decidedBy = 'cancelled',
  ): Promise<{ readonly task: RuntimeTask; readonly rejected: number }> {
    const task = await this.runtime.cancel(taskId)
    const rejected = await this.rejectOpen(taskId, decidedBy, 'abandoned')
    return { task, rejected }
  }

  /**
   * Delivers a message at most once per request and stage. The marker lives in
   * `settings`, so a restart does not repeat a notification.
   */
  private async notifyOnce(
    request: ApprovalRequestRecord,
    kind: ApprovalNotificationKind,
    now: number,
  ): Promise<boolean> {
    if (this.notifications === undefined && this.inbox === undefined) return false
    const marker = `${NOTIFIED_PREFIX}${request.id}:${kind}`
    if (readSetting(this.db, marker) !== null) return false

    const message: NotificationMessage = buildApprovalNotification(request, {
      kind,
      decisionUrl: this.decisionUrlFor,
      now: () => now,
    })
    let reached = false
    if (this.notifications !== undefined) {
      const deliveries = await this.notifications.send(message)
      reached = deliveries.some((delivery) => delivery.ok)
    }
    if (this.inbox !== undefined) {
      await this.inbox.enqueue(message)
      reached = true
    }
    if (!reached) return false
    writeSetting(this.db, marker, String(now), now)
    return true
  }

  private async requireTask(taskId: TaskId): Promise<RuntimeTask> {
    const task = await this.runtime.getTask(taskId)
    if (task === null) throw new FatalError(`Unknown task: ${taskId}`, { code: 'unknown_task' })
    return task
  }

  private async requireRequest(requestId: string): Promise<ApprovalRequestRecord> {
    const request = await this.store.get(requestId)
    if (request === null) {
      throw new FatalError(`Unknown approval request: ${requestId}`, { code: 'unknown_approval' })
    }
    return request
  }
}
