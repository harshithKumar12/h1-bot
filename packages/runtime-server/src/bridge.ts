import {
  FatalError,
  isAutonomyLevel,
  type ApprovalFilter,
  type ApprovalInboxPort,
  type ApprovalOutcome,
  type ApprovalRequestRecord,
  type AutonomyLevel,
  type BudgetLimits,
  type BudgetUsage,
  type NotificationMessage,
  type NotificationPort,
  type PolicyDecisionRecord,
  type PolicyPlanStep,
  type PolicyPort,
  type SandboxInfo,
  type SandboxPort,
  type StandingApprovalRef,
  type TaskId,
} from '@h1bot/contracts'
import type { DurableRuntime, RuntimeTask } from '@h1bot/runtime'
import { DurableBudgetStore } from '../../runtime/src/budgets/durable-budget.js'
import { SqliteAuditLog, type AuditRecord } from '../../runtime/src/audit/audit-log.js'
import {
  SqliteTakeOverStore,
  TakeOverController,
  type TakeOverDecision,
} from '../../runtime/src/scheduler/take-over.js'
import { FileSandbox, SqliteSandboxStore } from '../../sandbox/src/index.js'
import {
  HarnessApprovalService,
  type ApprovalTickResult,
  type HarnessApprovalServiceOptions,
  type PreflightBundleOptions,
  type PreflightBundleResult,
} from './approval-service.js'
import type { SignedDecision } from '../../notifier/src/index.js'

const AUTONOMY_PREFIX = 'h1bot.autonomy:'
const STANDING_PREFIX = 'h1bot.standing:'

const autonomyKey = (botId: string): string => `${AUTONOMY_PREFIX}${botId}`
const standingKey = (botId: string): string => `${STANDING_PREFIX}${botId}`
const DEFAULT_AUTONOMY: AutonomyLevel = 'act_within_limits'
const DEFAULT_TAKE_OVER_TTL_MS = 15 * 60_000

export interface HarnessBridgeOptions {
  readonly runtime: DurableRuntime
  /** Injected for tests; otherwise one is opened over the runtime database. */
  readonly approvals?: HarnessApprovalService
  readonly notifications?: NotificationPort
  readonly inbox?: ApprovalInboxPort
  readonly sandbox?: SandboxPort
  readonly budget?: DurableBudgetStore
  readonly policy?: PolicyPort
  readonly audit?: SqliteAuditLog
  readonly takeOver?: TakeOverController
  readonly now?: () => number
  /** Defaults to `act_within_limits`, matching the runtime's gate. */
  readonly autonomyFor?: (botId: string) => AutonomyLevel
  readonly signingKey?: string
  readonly decisionUrl?: HarnessApprovalServiceOptions['decisionUrl']
}

/** Everything the desktop and the acceptance harness read or call. */
export interface HarnessBridge {
  readonly approvals: {
    list(filter?: ApprovalFilter): Promise<readonly ApprovalRequestRecord[]>
    pending(filter?: { taskId?: TaskId; botId?: string }): Promise<readonly ApprovalRequestRecord[]>
    get(requestId: string): Promise<ApprovalRequestRecord | null>
    decide(input: {
      taskId: TaskId
      requestId: string
      outcome: ApprovalOutcome
      decidedBy?: string
      reason?: string
    }): Promise<ApprovalRequestRecord>
    decideSigned(input: {
      taskId: TaskId
      decision: SignedDecision | Record<string, unknown>
      decidedBy?: string
      reason?: string
    }): Promise<ApprovalRequestRecord>
    preflightBundle(
      taskId: TaskId,
      plan: readonly PolicyPlanStep[],
      options?: PreflightBundleOptions,
    ): Promise<PreflightBundleResult>
    tick(now?: number): Promise<ApprovalTickResult>
    rejectOpen(taskId: TaskId, decidedBy?: string, reason?: string): Promise<number>
  }
  readonly inbox: {
    list(): Promise<readonly NotificationMessage[]>
    decide(requestId: string, outcome: 'approved' | 'rejected', decidedBy: string): Promise<void>
  }
  readonly autonomy: {
    get(botId: string): AutonomyLevel
    set(botId: string, autonomy: AutonomyLevel): AutonomyLevel
  }
  readonly standingApprovals: {
    list(botId: string): readonly StandingApprovalRef[]
    revoke(botId: string, approvalId: string): boolean
  }
  readonly budget: {
    usage(taskId: TaskId): Promise<BudgetUsage>
    limits(taskId: TaskId): Promise<BudgetLimits>
  }
  readonly takeOver: {
    begin(input: { taskId: TaskId; by: string; ttlMs?: number }): Promise<{
      readonly decision: TakeOverDecision
      readonly task: RuntimeTask | null
    }>
    end(input: { taskId: TaskId; by: string }): Promise<boolean>
    current(taskId: TaskId): ReturnType<TakeOverController['current']>
  }
  readonly sandbox: {
    info(botId: string): Promise<readonly SandboxInfo[]>
  }
  readonly why: {
    autoApproved(taskId: TaskId): Promise<{
      readonly decisions: readonly PolicyDecisionRecord[]
      readonly audit: readonly AuditRecord[]
    }>
  }
  /** The service behind `approvals`, for callers that also need the store. */
  readonly service: HarnessApprovalService
  close(): Promise<void>
}

function readJson<T>(runtime: DurableRuntime, key: string, fallback: T): T {
  const row = runtime.database.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
  if (row === undefined) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

function writeJson(runtime: DurableRuntime, key: string, value: unknown, now: number): void {
  runtime.database.run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), now],
  )
}

function isStandingApproval(value: unknown): value is StandingApprovalRef {
  if (value === null || typeof value !== 'object') return false
  const record = value as Partial<StandingApprovalRef>
  return (
    typeof record.id === 'string' &&
    typeof record.tool === 'string' &&
    typeof record.argsHash === 'string' &&
    typeof record.tier === 'string' &&
    typeof record.expiresAt === 'number' &&
    typeof record.uses === 'number' &&
    typeof record.maxUses === 'number'
  )
}

/**
 * Integration seam for the desktop (WP-H).
 *
 * Every handler reads through to a durable store — `approval_requests`,
 * `budget_state`, `audit_events`, `settings`, `sandbox_snapshots` — and holds no
 * in-memory state of its own. Autonomy and standing approvals are stored under
 * `settings` keys so they survive a restart; the runtime's current gate
 * hard-codes `act_within_limits` and does not consult them (reported gap, see
 * README).
 */
export function wireHarness(options: HarnessBridgeOptions): HarnessBridge {
  const { runtime } = options
  const now = options.now ?? (() => Date.now())
  const defaults = {
    autonomyFor: options.autonomyFor ?? (() => DEFAULT_AUTONOMY),
  }
  const service =
    options.approvals ??
    new HarnessApprovalService({
      runtime,
      ...(options.notifications === undefined ? {} : { notifications: options.notifications }),
      ...(options.inbox === undefined ? {} : { inbox: options.inbox }),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.signingKey === undefined ? {} : { signingKey: options.signingKey }),
      ...(options.decisionUrl === undefined ? {} : { decisionUrl: options.decisionUrl }),
      autonomyFor: defaults.autonomyFor,
      now,
    })

  const budget = options.budget ?? new DurableBudgetStore(runtime.database, { now })
  const audit = options.audit ?? new SqliteAuditLog(runtime.database, { now })
  const takeOver =
    options.takeOver ?? new TakeOverController(new SqliteTakeOverStore(runtime.database))
  const sandbox =
    options.sandbox ??
    new FileSandbox({ store: new SqliteSandboxStore(runtime.database), now })

  return {
    approvals: {
      list: (filter = {}) => service.list(filter),
      pending: (filter = {}) => service.pending(filter),
      get: (requestId) => service.get(requestId),
      decide: (input) =>
        service.decide(
          input.taskId,
          input.requestId,
          input.outcome,
          input.decidedBy ?? 'human',
          input.reason,
        ),
      decideSigned: (input) =>
        service.decideSigned(
          input.taskId,
          input.decision,
          input.decidedBy ?? 'notification',
          input.reason,
        ),
      preflightBundle: (taskId, plan, preflight = {}) =>
        service.preflightBundle(taskId, plan, preflight),
      tick: (at) => service.tick(at ?? now()),
      rejectOpen: (taskId, decidedBy, reason) => service.rejectOpen(taskId, decidedBy, reason),
    },

    inbox: {
      list: async () => (options.inbox === undefined ? [] : options.inbox.pending()),
      decide: async (requestId, outcome, decidedBy) => {
        if (options.inbox === undefined) {
          throw new FatalError('No approval inbox is configured', { code: 'inbox_unavailable' })
        }
        await options.inbox.decide(requestId, outcome, decidedBy)
      },
    },

    autonomy: {
      get: (botId) => {
        const stored = readJson<unknown>(runtime, autonomyKey(botId), null)
        return isAutonomyLevel(stored) ? stored : defaults.autonomyFor(botId)
      },
      set: (botId, autonomy) => {
        if (!isAutonomyLevel(autonomy)) {
          throw new FatalError(`Unknown autonomy level: ${String(autonomy)}`, {
            code: 'invalid_autonomy',
          })
        }
        writeJson(runtime, autonomyKey(botId), autonomy, now())
        return autonomy
      },
    },

    standingApprovals: {
      list: (botId) => {
        const stored = readJson<unknown>(runtime, standingKey(botId), [])
        return Array.isArray(stored) ? stored.filter(isStandingApproval) : []
      },
      revoke: (botId, approvalId) => {
        const current = readJson<unknown>(runtime, standingKey(botId), [])
        const approvals = Array.isArray(current) ? current.filter(isStandingApproval) : []
        const next = approvals.filter((approval) => approval.id !== approvalId)
        if (next.length === approvals.length) return false
        writeJson(runtime, standingKey(botId), next, now())
        return true
      },
    },

    budget: {
      usage: (taskId) => budget.usage(taskId),
      limits: (taskId) => budget.limits(taskId),
    },

    takeOver: {
      begin: async (input) => {
        const decision = takeOver.acquire(
          input.taskId,
          input.by,
          now(),
          input.ttlMs ?? DEFAULT_TAKE_OVER_TTL_MS,
        )
        if (!decision.granted) return { decision, task: null }
        const task = await runtime.getTask(input.taskId)
        // A running agent yields the workspace; a parked one already holds none.
        if (task !== null && task.state === 'running') {
          return { decision, task: await runtime.pause(input.taskId) }
        }
        return { decision, task }
      },
      end: async (input) => takeOver.release(input.taskId, input.by),
      current: (taskId) => takeOver.current(taskId, now()),
    },

    sandbox: {
      info: (botId) => sandbox.list(botId),
    },

    why: {
      autoApproved: async (taskId) => {
        const decisions = options.policy?.decisions().filter((record) => record.taskId === taskId) ?? []
        return { decisions, audit: audit.query({ taskId }) }
      },
    },

    service,
    close: async () => undefined,
  }
}
