import { FatalError } from '@h1bot/contracts'
import type {
  BudgetLimitName,
  BudgetLimits,
  BudgetPort,
  BudgetUsage,
  BudgetVerdict,
  RunId,
  TaskId,
} from '@h1bot/contracts'
import type { SqlValue } from '../sqlite/database.js'

/**
 * Structural subset of `RuntimeDatabase` the ledger needs. Passing the runtime
 * database directly works; tests can pass an in-memory or temp-file database.
 */
export interface BudgetDatabase {
  get<T>(sql: string, params?: readonly SqlValue[]): T | undefined
  run(sql: string, params?: readonly SqlValue[]): number
  transaction<T>(fn: () => T): T
}

export interface DurableBudgetStoreOptions {
  /** Injected clock so wall-clock budgets are testable without sleeping. */
  readonly now?: () => number
}

interface BudgetRow {
  readonly limits: string
  readonly usage: string
  readonly started_at: number
  readonly stopped: number
  readonly stop_reason: string | null
}

/** Deterministic evaluation order: the first limit over its cap is reported. */
const LIMIT_ORDER: readonly BudgetLimitName[] = [
  'maxToolCalls',
  'maxTokens',
  'maxCostUsd',
  'maxWallClockMs',
]

const USAGE_KEY: Readonly<Record<BudgetLimitName, keyof BudgetUsage>> = {
  maxToolCalls: 'toolCalls',
  maxTokens: 'tokens',
  maxCostUsd: 'costUsd',
  maxWallClockMs: 'wallClockMs',
}

const EMPTY_ROW_SQL = `INSERT INTO budget_state
  (run_id, task_id, limits, usage, started_at, updated_at, stopped, stop_reason)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`

function parseRecord(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function toUsage(record: Record<string, unknown>): BudgetUsage {
  const usage: {
    tokens?: number
    costUsd?: number
    wallClockMs?: number
    toolCalls?: number
  } = {}
  const tokens = readNumber(record.tokens)
  if (tokens !== undefined) usage.tokens = tokens
  const costUsd = readNumber(record.costUsd)
  if (costUsd !== undefined) usage.costUsd = costUsd
  const wallClockMs = readNumber(record.wallClockMs)
  if (wallClockMs !== undefined) usage.wallClockMs = wallClockMs
  const toolCalls = readNumber(record.toolCalls)
  if (toolCalls !== undefined) usage.toolCalls = toolCalls
  return usage
}

function toLimits(record: Record<string, unknown>): BudgetLimits {
  const limits: {
    maxTokens?: number
    maxCostUsd?: number
    maxWallClockMs?: number
    maxToolCalls?: number
  } = {}
  const maxTokens = readNumber(record.maxTokens)
  if (maxTokens !== undefined) limits.maxTokens = maxTokens
  const maxCostUsd = readNumber(record.maxCostUsd)
  if (maxCostUsd !== undefined) limits.maxCostUsd = maxCostUsd
  const maxWallClockMs = readNumber(record.maxWallClockMs)
  if (maxWallClockMs !== undefined) limits.maxWallClockMs = maxWallClockMs
  const maxToolCalls = readNumber(record.maxToolCalls)
  if (maxToolCalls !== undefined) limits.maxToolCalls = maxToolCalls
  return limits
}

function addCounters(base: BudgetUsage, pending: BudgetUsage): BudgetUsage {
  const usage: {
    tokens?: number
    costUsd?: number
    toolCalls?: number
  } = {}
  for (const key of ['tokens', 'costUsd', 'toolCalls'] as const) {
    const left = readNumber(base[key])
    const right = readNumber(pending[key])
    if (left === undefined && right === undefined) continue
    usage[key] = (left ?? 0) + (right ?? 0)
  }
  return usage
}

function requireLimit(name: BudgetLimitName, value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  const integer = name === 'maxTokens' || name === 'maxToolCalls'
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))) {
    throw new FatalError(`Invalid budget limit ${name}: ${String(value)}`, {
      code: 'invalid_budget_limit',
    })
  }
  return value
}

function requireDelta(name: 'tokens' | 'costUsd' | 'toolCalls', value: number | undefined): number {
  if (value === undefined) return 0
  const integer = name !== 'costUsd'
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))) {
    throw new FatalError(`Invalid budget delta ${name}: ${String(value)}`, {
      code: 'invalid_budget_delta',
    })
  }
  return value
}

/**
 * Durable budget ledger (HX12) over the `budget_state` table.
 *
 * The ledger is checked before every step and consumes what the step actually
 * spent. It lives in SQLite, so a crash or restart can never reset a runaway
 * loop. Wall clock is derived from `startedAt` and the injected clock.
 */
export class DurableBudgetStore implements BudgetPort {
  private readonly db: BudgetDatabase
  private readonly now: () => number

  constructor(db: BudgetDatabase, options: DurableBudgetStoreOptions = {}) {
    this.db = db
    this.now = options.now ?? Date.now
  }

  /**
   * Persist the limits for a run. A reconfigure keeps the earlier `startedAt`
   * (wall clock is measured from the first start) and never resets usage.
   * `taskId` is not part of `BudgetPort`; pass it when the caller knows it so
   * the row can be joined back to its task.
   */
  async configure(
    runId: RunId,
    limits: BudgetLimits,
    startedAt?: number,
    taskId?: TaskId,
  ): Promise<void> {
    const started = startedAt ?? this.now()
    if (!Number.isFinite(started)) {
      throw new FatalError(`Invalid budget start time: ${String(started)}`, {
        code: 'invalid_budget_start',
      })
    }
    const maxToolCalls = requireLimit('maxToolCalls', limits.maxToolCalls)
    const maxTokens = requireLimit('maxTokens', limits.maxTokens)
    const maxCostUsd = requireLimit('maxCostUsd', limits.maxCostUsd)
    const maxWallClockMs = requireLimit('maxWallClockMs', limits.maxWallClockMs)
    const normalized: BudgetLimits = {
      ...(maxToolCalls === undefined ? {} : { maxToolCalls }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
      ...(maxWallClockMs === undefined ? {} : { maxWallClockMs }),
    }
    this.db.run(
      `${EMPTY_ROW_SQL}
       ON CONFLICT(run_id) DO UPDATE SET
         limits = excluded.limits,
         started_at = MIN(budget_state.started_at, excluded.started_at),
         updated_at = excluded.updated_at`,
      [
        runId,
        taskId ?? runId,
        JSON.stringify(normalized),
        '{}',
        started,
        this.now(),
        0,
        null,
      ],
    )
  }

  /**
   * Evaluate every present limit against stored usage plus the optional
   * pending spend. Counter fields are additive (a projected step cost); wall
   * clock uses the later of the derived value and the pending value. Pure:
   * state is never written.
   */
  async check(runId: RunId, pending: BudgetUsage = {}): Promise<BudgetVerdict> {
    const row = this.readRow(runId)
    const stored = row ? toUsage(parseRecord(row.usage)) : {}
    const derivedWall = row ? Math.max(0, this.now() - row.started_at) : undefined
    const pendingWall = readNumber(pending.wallClockMs)
    const wallClockMs =
      derivedWall === undefined && pendingWall === undefined
        ? undefined
        : Math.max(derivedWall ?? 0, pendingWall ?? 0)
    const usage: BudgetUsage = {
      ...addCounters(stored, pending),
      ...(wallClockMs === undefined ? {} : { wallClockMs }),
    }
    if (!row) return { decision: 'ok', usage, remaining: {} }

    const limits = toLimits(parseRecord(row.limits))
    for (const name of LIMIT_ORDER) {
      const limitValue = limits[name]
      if (limitValue === undefined) continue
      const used = usage[USAGE_KEY[name]] ?? 0
      if (used >= limitValue) {
        return { decision: 'exceeded', limit: name, used, limitValue, usage }
      }
    }

    const remaining: {
      tokens?: number
      costUsd?: number
      wallClockMs?: number
      toolCalls?: number
    } = {}
    for (const name of LIMIT_ORDER) {
      const limitValue = limits[name]
      if (limitValue === undefined) continue
      const key = USAGE_KEY[name]
      remaining[key] = Math.max(0, limitValue - (usage[key] ?? 0))
    }
    return { decision: 'ok', usage, remaining }
  }

  /**
   * Add a step's spend atomically and return the new counters. A run with no
   * configured row gets a row with empty limits, so usage stays durable even
   * when no budget was set. Wall clock is derived from `startedAt`, so a
   * `wallClockMs` delta is ignored.
   *
   * Negative, NaN, infinite or fractional count deltas are rejected: a broken
   * caller must not be able to rewind or inflate the ledger silently.
   */
  async consume(runId: RunId, delta: BudgetUsage): Promise<BudgetUsage> {
    const tokens = requireDelta('tokens', delta.tokens)
    const costUsd = requireDelta('costUsd', delta.costUsd)
    const toolCalls = requireDelta('toolCalls', delta.toolCalls)

    return this.db.transaction(() => {
      const row = this.readRow(runId)
      if (!row) {
        const usage: BudgetUsage = {
          ...(tokens === 0 ? {} : { tokens }),
          ...(costUsd === 0 ? {} : { costUsd }),
          ...(toolCalls === 0 ? {} : { toolCalls }),
        }
        const now = this.now()
        this.db.run(`${EMPTY_ROW_SQL}`, [
          runId,
          runId,
          '{}',
          JSON.stringify(usage),
          now,
          now,
          0,
          null,
        ])
        return usage
      }

      const current = toUsage(parseRecord(row.usage))
      const usage: BudgetUsage = {
        ...(current.tokens === undefined && tokens === 0 ? {} : { tokens: (current.tokens ?? 0) + tokens }),
        ...(current.costUsd === undefined && costUsd === 0
          ? {}
          : { costUsd: (current.costUsd ?? 0) + costUsd }),
        ...(current.toolCalls === undefined && toolCalls === 0
          ? {}
          : { toolCalls: (current.toolCalls ?? 0) + toolCalls }),
      }
      this.db.run('UPDATE budget_state SET usage = ?, updated_at = ? WHERE run_id = ?', [
        JSON.stringify(usage),
        this.now(),
        runId,
      ])
      return usage
    })
  }

  async limits(runId: RunId): Promise<BudgetLimits> {
    const row = this.readRow(runId)
    return row ? toLimits(parseRecord(row.limits)) : {}
  }

  async usage(runId: RunId): Promise<BudgetUsage> {
    const row = this.readRow(runId)
    if (!row) return {}
    return {
      ...toUsage(parseRecord(row.usage)),
      wallClockMs: Math.max(0, this.now() - row.started_at),
    }
  }

  /**
   * Mark the run stopped for a non-budget reason (cancel, take-over, policy).
   * A stop is deliberately *not* reported as a budget breach: callers ask
   * `isStopped` so the run ends for the real reason.
   */
  stop(runId: RunId, reason: string): void {
    const now = this.now()
    this.db.run(
      `${EMPTY_ROW_SQL}
       ON CONFLICT(run_id) DO UPDATE SET
         stopped = 1,
         stop_reason = excluded.stop_reason,
         updated_at = excluded.updated_at`,
      [runId, runId, '{}', '{}', now, now, 1, reason],
    )
  }

  isStopped(runId: RunId): boolean {
    return this.readRow(runId)?.stopped === 1
  }

  stopReason(runId: RunId): string | null {
    return this.readRow(runId)?.stop_reason ?? null
  }

  private readRow(runId: RunId): BudgetRow | undefined {
    return this.db.get<BudgetRow>(
      'SELECT limits, usage, started_at, stopped, stop_reason FROM budget_state WHERE run_id = ?',
      [runId],
    )
  }
}
