import type { RunId, TaskId, TriggerEvent, TriggerOutcome, TriggerPort } from '@h1bot/contracts'
import { AutomationError } from './errors.js'

/**
 * Durable trigger → run mapping (HX5).
 *
 * A delivery is deduped before anything happens. The store claims the event key
 * with one atomic write, the router then starts or signals through the injected
 * runner adapter, and the terminal outcome (plus the task/run ids) is written
 * back in a single row. A crash between the two writes leaves the key claimed as
 * `pending`, so a redelivery is reported as `duplicate` instead of starting a
 * second run. Only one event per key ever reaches the runner.
 */

export type DedupeOutcome = 'pending' | 'started' | 'signaled' | 'rejected'

/** One `trigger_dedupe` row. `pending` means claimed but not yet decided. */
export interface DedupeRecord {
  readonly key: string
  readonly outcome: DedupeOutcome
  readonly taskId?: TaskId
  readonly runId?: RunId
  readonly createdAt: number
}

/** Persistence seam for the runtime's `trigger_dedupe` table. */
export interface TriggerDedupeStore {
  /**
   * Atomically claim `key`. Returns `undefined` when this delivery owns the key,
   * or the existing record when the event was already delivered.
   */
  claim(key: string, now: number): DedupeRecord | undefined
  /** Write the terminal decision for a previously claimed key. */
  record(
    key: string,
    outcome: Exclude<DedupeOutcome, 'pending'>,
    taskId?: TaskId,
    runId?: RunId,
  ): void
  get(key: string): DedupeRecord | undefined
}

export class InMemoryTriggerDedupeStore implements TriggerDedupeStore {
  private readonly records = new Map<string, DedupeRecord>()

  claim(key: string, now: number): DedupeRecord | undefined {
    const existing = this.records.get(key)
    if (existing) return existing
    this.records.set(key, Object.freeze({ key, outcome: 'pending', createdAt: now }))
    return undefined
  }

  record(
    key: string,
    outcome: Exclude<DedupeOutcome, 'pending'>,
    taskId?: TaskId,
    runId?: RunId,
  ): void {
    const existing = this.records.get(key)
    if (!existing) {
      throw new AutomationError('not_found', `No dedupe claim exists for ${key}`)
    }
    this.records.set(
      key,
      Object.freeze({
        key,
        outcome,
        createdAt: existing.createdAt,
        ...(taskId === undefined ? {} : { taskId }),
        ...(runId === undefined ? {} : { runId }),
      }),
    )
  }

  get(key: string): DedupeRecord | undefined {
    return this.records.get(key)
  }
}

/**
 * The slice of a SQLite connection the durable stores use. The runtime already
 * owns the database handle (`RuntimeDatabase.raw`) and its migrations, so the
 * automation package never opens or migrates a database itself.
 */
export type SqliteValue = string | number | bigint | boolean | null | Uint8Array

export interface SqliteStatement {
  run(...params: SqliteValue[]): { readonly changes: number }
  get(...params: SqliteValue[]): unknown
  all(...params: SqliteValue[]): unknown[]
}

export interface SqliteConnection {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}

const DEDUPE_OUTCOMES: readonly DedupeOutcome[] = ['pending', 'started', 'signaled', 'rejected']

interface DedupeRow {
  readonly key?: unknown
  readonly outcome?: unknown
  readonly task_id?: unknown
  readonly run_id?: unknown
  readonly created_at?: unknown
}

function toDedupeRecord(value: unknown): DedupeRecord {
  const row = (value ?? {}) as DedupeRow
  if (
    typeof row.key !== 'string' ||
    typeof row.outcome !== 'string' ||
    !(DEDUPE_OUTCOMES as readonly string[]).includes(row.outcome) ||
    typeof row.created_at !== 'number'
  ) {
    throw new AutomationError('invalid_definition', 'A trigger_dedupe row is malformed')
  }
  return {
    key: row.key,
    outcome: row.outcome as DedupeOutcome,
    createdAt: row.created_at,
    ...(typeof row.task_id === 'string' ? { taskId: row.task_id } : {}),
    ...(typeof row.run_id === 'string' ? { runId: row.run_id } : {}),
  }
}

/** Durable dedupe over the runtime's `trigger_dedupe` table. */
export class SqliteTriggerDedupeStore implements TriggerDedupeStore {
  private readonly db: SqliteConnection

  constructor(db: SqliteConnection) {
    this.db = db
    // Idempotent: migration 0008 normally creates this table. A caller that only
    // has the handle still gets a usable store.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS trigger_dedupe (
        key TEXT PRIMARY KEY,
        outcome TEXT NOT NULL,
        task_id TEXT,
        run_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trigger_dedupe_task_idx ON trigger_dedupe(task_id);
    `)
  }

  claim(key: string, now: number): DedupeRecord | undefined {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO trigger_dedupe (key, outcome, created_at) VALUES (?, ?, ?)')
      .run(key, 'pending', now)
    if (result.changes > 0) return undefined
    const existing = this.get(key)
    if (!existing) {
      throw new AutomationError('not_found', `The dedupe row for ${key} could not be read`)
    }
    return existing
  }

  record(
    key: string,
    outcome: Exclude<DedupeOutcome, 'pending'>,
    taskId?: TaskId,
    runId?: RunId,
  ): void {
    const result = this.db
      .prepare('UPDATE trigger_dedupe SET outcome = ?, task_id = ?, run_id = ? WHERE key = ?')
      .run(outcome, taskId ?? null, runId ?? null, key)
    if (result.changes === 0) {
      throw new AutomationError('not_found', `No dedupe claim exists for ${key}`)
    }
  }

  get(key: string): DedupeRecord | undefined {
    const row = this.db
      .prepare('SELECT key, outcome, task_id, run_id, created_at FROM trigger_dedupe WHERE key = ?')
      .get(key)
    return row === null || row === undefined ? undefined : toDedupeRecord(row)
  }
}

/** The natural dedupe key for an event. A caller-supplied key wins. */
export function triggerEventKey(event: TriggerEvent): string {
  return event.dedupeKey ?? `${event.source}:${event.eventId}`
}

export interface TriggerStartInput {
  readonly event: TriggerEvent
}

export type TriggerStartResult =
  | { readonly kind: 'started'; readonly taskId: TaskId; readonly runId: RunId }
  | { readonly kind: 'rejected'; readonly reason: string }

export interface TriggerSignalInput {
  readonly taskId: TaskId
  readonly event: TriggerEvent
}

export type TriggerSignalResult =
  | { readonly kind: 'signaled'; readonly runId: RunId }
  | { readonly kind: 'rejected'; readonly reason: string }

/**
 * The durable runner, seen from the trigger router. `startRun` creates a task
 * and its first run; `signalRun` resumes a waiting/paused task. Both answer with
 * ids or a refusal — throwing is treated as a refusal too.
 */
export interface TriggerRunnerAdapter {
  startRun(input: TriggerStartInput): Promise<TriggerStartResult>
  signalRun(input: TriggerSignalInput): Promise<TriggerSignalResult>
}

export interface DurableTriggerRouterOptions {
  readonly store: TriggerDedupeStore
  readonly runner: TriggerRunnerAdapter
  readonly now?: () => number
  /**
   * Called when the dedupe write fails after the run was started or signalled.
   * The trigger outcome is still returned, so the caller never sees a silent
   * duplicate; telemetry or a reconciliation job can repair the row.
   */
  readonly onStoreError?: (error: unknown) => void
}

function reasonOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : 'the runtime refused the trigger'
}

function replay(eventKey: string, record: DedupeRecord): TriggerOutcome {
  if (record.outcome === 'rejected') {
    return { kind: 'rejected', eventKey, reason: 'this delivery was rejected earlier' }
  }
  return {
    kind: 'duplicate',
    eventKey,
    ...(record.taskId === undefined ? {} : { taskId: record.taskId }),
    ...(record.runId === undefined ? {} : { runId: record.runId }),
  }
}

export class DurableTriggerRouter implements TriggerPort {
  private readonly store: TriggerDedupeStore
  private readonly runner: TriggerRunnerAdapter
  private readonly now: () => number
  private readonly onStoreError: ((error: unknown) => void) | undefined

  constructor(options: DurableTriggerRouterOptions) {
    this.store = options.store
    this.runner = options.runner
    this.now = options.now ?? Date.now
    this.onStoreError = options.onStoreError
  }

  async signal(event: TriggerEvent): Promise<TriggerOutcome> {
    const eventKey = triggerEventKey(event)

    let claimed: DedupeRecord | undefined
    try {
      claimed = this.store.claim(eventKey, this.now())
    } catch (error) {
      // Without a durable claim a second delivery could start a second run, so
      // this fails closed instead of running undeduped.
      this.report(error)
      return { kind: 'rejected', eventKey, reason: 'the trigger dedupe store is unavailable' }
    }
    if (claimed) return replay(eventKey, claimed)

    if (event.taskId === undefined) return this.startNew(eventKey, event)
    return this.signalExisting(eventKey, event, event.taskId)
  }

  private async startNew(eventKey: string, event: TriggerEvent): Promise<TriggerOutcome> {
    if (event.botId === undefined && event.accountId === undefined && event.workflowId === undefined) {
      const reason = 'the event names no bot, account or workflow'
      this.finish(eventKey, 'rejected')
      return { kind: 'rejected', eventKey, reason }
    }

    try {
      const result = await this.runner.startRun({ event })
      if (result.kind === 'rejected') {
        this.finish(eventKey, 'rejected')
        return { kind: 'rejected', eventKey, reason: result.reason }
      }
      this.finish(eventKey, 'started', result.taskId, result.runId)
      return { kind: 'started', taskId: result.taskId, runId: result.runId }
    } catch (error) {
      const reason = reasonOf(error)
      this.finish(eventKey, 'rejected')
      return { kind: 'rejected', eventKey, reason }
    }
  }

  private async signalExisting(
    eventKey: string,
    event: TriggerEvent,
    taskId: TaskId,
  ): Promise<TriggerOutcome> {
    try {
      const result = await this.runner.signalRun({ taskId, event })
      if (result.kind === 'rejected') {
        this.finish(eventKey, 'rejected')
        return { kind: 'rejected', eventKey, reason: result.reason }
      }
      this.finish(eventKey, 'signaled', taskId, result.runId)
      return { kind: 'signaled', taskId, runId: result.runId }
    } catch (error) {
      const reason = reasonOf(error)
      this.finish(eventKey, 'rejected')
      return { kind: 'rejected', eventKey, reason }
    }
  }

  /**
   * One write after the side effect. A failure here is reported, never thrown:
   * the run really started, and hiding that would invite a retry that duplicates
   * work.
   */
  private finish(
    key: string,
    outcome: Exclude<DedupeOutcome, 'pending'>,
    taskId?: TaskId,
    runId?: RunId,
  ): void {
    try {
      this.store.record(key, outcome, taskId, runId)
    } catch (error) {
      this.report(error)
    }
  }

  private report(error: unknown): void {
    if (!this.onStoreError) return
    try {
      this.onStoreError(error)
    } catch {
      // A listener must never break a trigger delivery.
    }
  }
}
