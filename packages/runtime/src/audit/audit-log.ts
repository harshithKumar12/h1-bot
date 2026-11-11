import { FatalError } from '@h1bot/contracts'
import type { RuntimeDatabase } from '../sqlite/database.js'
import { newId } from '../util.js'

/**
 * Structured audit trail for a task (HX11).
 *
 * Every row is already-redacted plain data: the model call payload carries the
 * redacted prompt/response, the tool payload carries redacted args/result. This
 * store never inspects or rewrites the payload, so a caller that leaks a secret
 * into the payload leaks it into the log; callers must redact first (see
 * `redactModelExchange` in the harness adapter).
 *
 * `seq` is monotonic per task and allocated by SQLite in the same statement as
 * the insert, so two writers can never reuse it. The unique index
 * `audit_events(task_id, seq)` is the backstop; a collision is retried once.
 */
export const AUDIT_KINDS = ['model_call', 'tool_call', 'approval', 'state_change'] as const
export type AuditKind = (typeof AUDIT_KINDS)[number]

export interface ModelCallAuditPayload {
  /** Already redacted by the caller. */
  readonly prompt: string
  /** Already redacted by the caller. */
  readonly response: string
  readonly tokensIn: number
  readonly tokensOut: number
  /** Model id, e.g. `deepseek-chat`. */
  readonly model: string
  readonly durationMs: number
}

export interface ToolCallAuditPayload {
  readonly tool: string
  /** Already redacted by the caller. */
  readonly args: unknown
  /** Already redacted by the caller. */
  readonly result: unknown
  readonly durationMs: number
  readonly ok: boolean
}

export type ApprovalAuditDecision = 'approved' | 'rejected' | 'expired' | 'escalated'

export interface ApprovalAuditPayload {
  readonly requestId: string
  /** Risk tier label from the policy engine (WP-A). */
  readonly tier: string
  readonly decision: ApprovalAuditDecision
  readonly decidedBy: string
}

export interface StateChangeAuditPayload {
  readonly from: string
  readonly to: string
  readonly reason?: string
}

export interface AuditPayloadByKind {
  readonly model_call: ModelCallAuditPayload
  readonly tool_call: ToolCallAuditPayload
  readonly approval: ApprovalAuditPayload
  readonly state_change: StateChangeAuditPayload
}

export type AuditPayload = AuditPayloadByKind[AuditKind]

export interface AuditRecordBase {
  readonly id: string
  readonly taskId: string
  readonly runId?: string
  readonly seq: number
  readonly ts: number
}

export interface ModelCallAuditRecord extends AuditRecordBase {
  readonly type: 'model_call'
  readonly payload: ModelCallAuditPayload
}

export interface ToolCallAuditRecord extends AuditRecordBase {
  readonly type: 'tool_call'
  readonly payload: ToolCallAuditPayload
}

export interface ApprovalAuditRecord extends AuditRecordBase {
  readonly type: 'approval'
  readonly payload: ApprovalAuditPayload
}

export interface StateChangeAuditRecord extends AuditRecordBase {
  readonly type: 'state_change'
  readonly payload: StateChangeAuditPayload
}

export type AuditRecord =
  | ModelCallAuditRecord
  | ToolCallAuditRecord
  | ApprovalAuditRecord
  | StateChangeAuditRecord

export type AuditRecordOf<T extends AuditKind> = Extract<AuditRecord, { readonly type: T }>

export interface AuditAppendInput<T extends AuditKind = AuditKind> {
  readonly taskId: string
  readonly runId?: string
  readonly type: T
  /** Defaults to the store clock. */
  readonly ts?: number
  readonly payload: AuditPayloadByKind[T]
}

export interface AuditQuery {
  readonly taskId: string
  readonly runId?: string
  readonly type?: AuditKind
  /** Exclusive lower bound on `seq` (like `RuntimePort.history`). */
  readonly since?: number
  /** Maximum rows to return, oldest first. */
  readonly limit?: number
}

export interface SqliteAuditLogOptions {
  readonly now?: () => number
  readonly id?: () => string
}

interface AuditRow {
  readonly id: string
  readonly task_id: string
  readonly run_id: string | null
  readonly seq: number
  readonly type: string
  readonly ts: number
  readonly payload: string
}

const COLUMNS = 'id, task_id, run_id, seq, type, ts, payload'

function isAuditKind(value: string): value is AuditKind {
  return (AUDIT_KINDS as readonly string[]).includes(value)
}

function parsePayload(raw: string, row: AuditRow): AuditPayload {
  try {
    return JSON.parse(raw) as AuditPayload
  } catch {
    throw new FatalError(`Audit record ${row.id} has a corrupt payload`, {
      code: 'corrupt_audit_payload',
      details: { seq: row.seq, taskId: row.task_id },
    })
  }
}

function mapRow(row: AuditRow): AuditRecord {
  if (!isAuditKind(row.type)) {
    throw new FatalError(`Audit record ${row.id} has an unknown kind: ${row.type}`, {
      code: 'invalid_audit_kind',
      details: { seq: row.seq, taskId: row.task_id },
    })
  }
  const base = {
    id: row.id,
    taskId: row.task_id,
    seq: row.seq,
    ts: row.ts,
    ...(row.run_id === null ? {} : { runId: row.run_id }),
  }
  const payload = parsePayload(row.payload, row)
  switch (row.type) {
    case 'model_call':
      return { ...base, type: row.type, payload: payload as ModelCallAuditPayload }
    case 'tool_call':
      return { ...base, type: row.type, payload: payload as ToolCallAuditPayload }
    case 'approval':
      return { ...base, type: row.type, payload: payload as ApprovalAuditPayload }
    default:
      return { ...base, type: 'state_change', payload: payload as StateChangeAuditPayload }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

export class SqliteAuditLog {
  private readonly now: () => number
  private readonly nextId: () => string

  constructor(
    private readonly db: RuntimeDatabase,
    options: SqliteAuditLogOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.nextId = options.id ?? (() => newId('audit'))
  }

  /**
   * Append one record. The insert allocates `MAX(seq) + 1` for the task in a
   * single statement; the unique index guards against a racing writer and the
   * whole attempt is retried once before the collision is surfaced.
   */
  append<T extends AuditKind>(input: AuditAppendInput<T>): AuditRecordOf<T> {
    const ts = input.ts ?? this.now()
    const payload = JSON.stringify(input.payload)

    for (let attempt = 0; ; attempt += 1) {
      const id = this.nextId()
      try {
        this.db.run(
          `INSERT INTO audit_events (${COLUMNS})
           SELECT ?, ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?
           FROM audit_events WHERE task_id = ?`,
          [id, input.taskId, input.runId ?? null, input.type, ts, payload, input.taskId],
        )
      } catch (error) {
        if (attempt === 0 && isUniqueViolation(error)) continue
        throw error
      }
      const row = this.db.get<AuditRow>(`SELECT ${COLUMNS} FROM audit_events WHERE id = ?`, [id])
      if (!row) {
        throw new FatalError(`Audit record ${id} disappeared after insert`, { code: 'audit_insert_failed' })
      }
      return mapRow(row) as AuditRecordOf<T>
    }
  }

  /** Ordered (seq ascending) records for one task, filtered by the query. */
  query(query: AuditQuery): AuditRecord[] {
    const clauses = ['task_id = ?']
    const params: Array<string | number> = [query.taskId]
    if (query.runId !== undefined) {
      clauses.push('run_id = ?')
      params.push(query.runId)
    }
    if (query.type !== undefined) {
      clauses.push('type = ?')
      params.push(query.type)
    }
    if (query.since !== undefined) {
      clauses.push('seq > ?')
      params.push(query.since)
    }
    let sql = `SELECT ${COLUMNS} FROM audit_events WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`
    if (query.limit !== undefined) {
      if (!Number.isInteger(query.limit) || query.limit < 0) {
        throw new FatalError(`Audit query limit must be a non-negative integer, got ${query.limit}`, {
          code: 'invalid_audit_query',
        })
      }
      sql += ' LIMIT ?'
      params.push(query.limit)
    }
    return this.db.all<AuditRow>(sql, params).map(mapRow)
  }

  /**
   * Retention: drop the oldest records beyond the newest `keep`. The newest
   * record is always retained (even with `keep = 0`) so the per-task seq
   * watermark survives and the next append keeps increasing.
   */
  prune(taskId: string, keep: number): number {
    if (!Number.isInteger(keep) || keep < 0) {
      throw new FatalError(`Audit prune keep must be a non-negative integer, got ${keep}`, {
        code: 'invalid_audit_prune',
      })
    }
    const oldestKept = this.db.get<{ seq: number }>(
      'SELECT seq FROM audit_events WHERE task_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?',
      [taskId, Math.max(1, keep) - 1],
    )
    if (!oldestKept) return 0
    return this.db.run('DELETE FROM audit_events WHERE task_id = ? AND seq < ?', [taskId, oldestKept.seq])
  }
}
