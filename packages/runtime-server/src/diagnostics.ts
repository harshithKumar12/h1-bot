import type { EventEnvelope } from '@h1bot/contracts'
import type { DurableRuntime, RecoveryReport, RuntimeTask } from '@h1bot/runtime'
import { redactEventEnvelope, type Redactor } from '@h1bot/safety'
import type { EntitlementService } from './entitlement.js'
import type { LockStatus } from './instance-lock.js'
import { toBotView, toTaskSummary, type DiagnosticsExport, type DiagnosticsReport } from './views.js'
import type { BotWorkspaceStore } from './workspace-store.js'

/**
 * Diagnostics (V4): a truthful, secret-free snapshot of the local server.
 *
 * Everything here is derived from durable state and the guard's own config.
 * The launch token, the control-plane bearer token and every secret value are
 * absent by construction: this module never receives them.
 */
export interface DiagnosticsServerInfo {
  readonly version: string
  readonly pid: number
  readonly port: number
  readonly host: string
  readonly startedAt: number
  readonly dbPath: string
}

export interface DiagnosticsSources {
  readonly runtime: DurableRuntime
  readonly entitlement: EntitlementService
  readonly guard: { toJSON(): Record<string, unknown> }
  readonly lock: () => LockStatus
  readonly recovery: RecoveryReport | null
  readonly server: DiagnosticsServerInfo
  readonly workspaceStore: BotWorkspaceStore
  readonly secretNames?: () => Promise<readonly string[]>
  /** Scrub values that reached durable state before this layer existed. */
  readonly redactor?: Redactor
  readonly now?: () => number
  readonly errorLimit?: number
}

const MAX_ERRORS = 100

/**
 * Diagnostic events describe normal machine steps too (`lease.acquired`,
 * `step.attempt`). Only the ones that name a failure belong in an error report.
 */
function isFailureDiagnostic(type: string, payload: unknown): boolean {
  if (type === 'error') return true
  if (payload === null || typeof payload !== 'object') return false
  const reason = (payload as { reason?: unknown }).reason
  return typeof reason === 'string' && /fail|error|lost|exhaust|timeout|abort|recover|crash|denied|reject/i.test(reason)
}

function classify(payload: unknown): { kind: string; code?: string; message: string } | null {
  if (payload === null || typeof payload !== 'object') return null
  const record = payload as { kind?: unknown; code?: unknown; message?: unknown; reason?: unknown }
  const kind = typeof record.kind === 'string' ? record.kind : null
  const message =
    typeof record.message === 'string'
      ? record.message
      : typeof record.reason === 'string'
        ? record.reason
        : null
  if (kind === null && message === null) return null
  return {
    kind: kind ?? 'error',
    ...(typeof record.code === 'string' ? { code: record.code } : {}),
    message: message ?? 'An error was recorded for this task.',
  }
}

async function collectErrors(
  runtime: DurableRuntime,
  tasks: readonly RuntimeTask[],
  limit: number,
  redactor?: Redactor,
): Promise<DiagnosticsReport['errors']> {
  const clean = (message: string): string =>
    redactor === undefined ? message : redactor.redactText(message)
  const errors: Array<DiagnosticsReport['errors'][number]> = []
  for (const task of tasks) {
    if (task.lastError !== undefined) {
      errors.push({
        taskId: task.id,
        botId: task.botId,
        seq: 0,
        ts: task.updatedAt,
        kind: task.lastError.kind,
        ...(task.lastError.code === undefined ? {} : { code: task.lastError.code }),
        message: clean(task.lastError.message),
      })
    }
    let events: EventEnvelope[]
    try {
      events = await runtime.history(task.id)
    } catch {
      continue
    }
    for (const event of events) {
      if (!isFailureDiagnostic(event.type, event.payload)) continue
      const detail = classify(event.payload)
      if (detail === null) continue
      errors.push({
        taskId: task.id,
        botId: task.botId,
        seq: event.seq,
        ts: event.ts,
        ...detail,
        message: clean(detail.message),
      })
    }
  }
  // Newest first, then bounded: a diagnostics export must stay readable.
  return errors
    .toSorted((left, right) => right.ts - left.ts)
    .slice(0, limit)
}

export async function buildDiagnostics(
  sources: DiagnosticsSources,
): Promise<DiagnosticsExport> {
  const now = sources.now ?? (() => Date.now())
  const redactor = sources.redactor
  const runtime = sources.runtime
  const tasks = await runtime.listTasks()
  const bots = (await runtime.listBots()).map((bot) =>
    toBotView(bot, tasks, sources.workspaceStore.get(bot.id) ?? bot.id),
  )
  const counts: Record<string, number> = {}
  let events = 0
  const eventHistory: Record<string, readonly unknown[]> = {}
  for (const task of tasks) {
    counts[task.state] = (counts[task.state] ?? 0) + 1
    try {
      const history = await runtime.history(task.id)
      events += history.length
      eventHistory[task.id] =
        redactor === undefined
          ? history
          : history.map((event) => redactEventEnvelope(event, redactor))
    } catch {
      eventHistory[task.id] = []
    }
  }

  const verify = runtime.verify()
  const plan = await sources.entitlement.snapshot()
  const lock = sources.lock()
  const errors = await collectErrors(runtime, tasks, sources.errorLimit ?? MAX_ERRORS, redactor)

  const report: DiagnosticsReport = {
    generatedAt: now(),
    server: {
      ...sources.server,
      uptimeMs: Math.max(0, now() - sources.server.startedAt),
      instanceLock: {
        locked: lock.locked,
        stale: lock.stale,
        pid: lock.record?.pid ?? null,
      },
    },
    runtime: {
      dbPath: sources.server.dbPath,
      migrations: runtime.appliedMigrations(),
      verify: { ok: verify.ok, problems: verify.problems },
      bots: bots.length,
      tasks: counts,
      events,
    },
    entitlement: {
      plan: plan.entitlement?.plan ?? null,
      status: plan.entitlement?.status ?? null,
      fetchedAt: plan.fetchedAt,
      online: plan.online,
      stale: plan.stale,
      error: plan.error,
    },
    guard: sources.guard.toJSON(),
    recovery: {
      reclaimed: sources.recovery?.reclaimed ?? [],
      resumable: sources.recovery?.resumable ?? [],
      waitingApproval: sources.recovery?.waitingApproval ?? [],
    },
    errors,
  }

  return {
    report,
    bots,
    tasks: tasks.map(toTaskSummary),
    events: eventHistory,
    secretNames: sources.secretNames === undefined ? [] : await sources.secretNames(),
  }
}
