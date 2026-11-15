import {
  FatalError,
  signScopedToken,
  verifyScopedToken,
} from '@h1bot/contracts'
import type {
  ApprovalCreateInput,
  ApprovalDecision,
  ApprovalFilter,
  ApprovalPort,
  ApprovalRequestRecord,
  ApprovalStatus,
  ExpectedTokenScope,
  RiskTier,
  ScopedApprovalToken,
} from '@h1bot/contracts'
import { newId } from '../util.js'

/** Values SQLite accepts; mirrors `RuntimeDatabase`'s parameter type. */
export type ApprovalSqlValue = string | number | null | Uint8Array

/**
 * The tiny slice of a database the approval store needs (HX1). `RuntimeDatabase`
 * implements the same shape through `approvalDatabase()`.
 */
export interface ApprovalDatabase {
  run(sql: string, params?: readonly ApprovalSqlValue[]): number
  get<T>(sql: string, params?: readonly ApprovalSqlValue[]): T | undefined
  all<T>(sql: string, params?: readonly ApprovalSqlValue[]): T[]
  /** Runs `fn` inside one transaction; nested calls join the outer one. */
  tx<T>(fn: () => T): T
}

/** Adapts `RuntimeDatabase` (whose transaction method is named `transaction`). */
export function approvalDatabase(db: {
  run(sql: string, params?: readonly ApprovalSqlValue[]): number
  get<T>(sql: string, params?: readonly ApprovalSqlValue[]): T | undefined
  all<T>(sql: string, params?: readonly ApprovalSqlValue[]): T[]
  transaction<T>(fn: () => T): T
}): ApprovalDatabase {
  return {
    run: (sql, params) => db.run(sql, params),
    get: <T>(sql: string, params?: readonly ApprovalSqlValue[]) => db.get<T>(sql, params),
    all: <T>(sql: string, params?: readonly ApprovalSqlValue[]) => db.all<T>(sql, params),
    tx: <T>(fn: () => T) => db.transaction(fn),
  }
}

export interface DurableApprovalStoreOptions {
  readonly db: ApprovalDatabase
  /**
   * HMAC key for scoped tokens. Required. The runtime derives a per-install key
   * and keeps it in `settings`; tests may pass a fixed 32-character key.
   */
  readonly signingKey: string
  readonly now?: () => number
  /** Minted tokens never outlive their request; this caps them further. */
  readonly tokenTtlMs?: number
}

/** A stored, still-unconsumed token found by its exact scope. */
export interface StoredApprovalToken {
  readonly requestId: string
  readonly taskId: string
  readonly token: ScopedApprovalToken
  readonly consumedAt?: number
}

export type TokenConsumeFailure =
  | 'not_found'
  | 'expired'
  | 'mismatch'
  | 'bad_signature'
  | 'already_consumed'

export type TokenConsumeResult =
  | { readonly ok: true; readonly token: ScopedApprovalToken }
  | { readonly ok: false; readonly reason: TokenConsumeFailure }

const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60_000

interface RequestRow {
  readonly id: string
  readonly task_id: string
  readonly bot_id: string
  readonly run_id: string | null
  readonly step_id: string | null
  readonly todo_id: string | null
  readonly tool: string
  readonly args: string
  readonly args_hash: string
  readonly risk_tier: string
  readonly risk_summary: string
  readonly proposed_outcome: string
  readonly reason: string
  readonly status: string
  readonly mandatory: number
  readonly created_at: number
  readonly expires_at: number
  readonly decided_at: number | null
  readonly decided_by: string | null
  readonly escalation_level: number
  readonly escalated_at: number | null
  readonly idempotency_key: string
  readonly bundle_id: string | null
}

interface TokenRow {
  readonly id: string
  readonly request_id: string
  readonly task_id: string
  readonly run_id: string
  readonly step_id: string
  readonly tool: string
  readonly args_hash: string
  readonly approver: string
  readonly issued_at: number
  readonly expires_at: number
  readonly signature: string
  readonly consumed_at: number | null
}

const OPEN_STATUSES: readonly ApprovalStatus[] = ['pending', 'escalated']

function parseArgs(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

function mapRequest(row: RequestRow): ApprovalRequestRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    botId: row.bot_id,
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    ...(row.step_id === null ? {} : { stepId: row.step_id }),
    ...(row.todo_id === null ? {} : { todoId: row.todo_id }),
    tool: row.tool,
    args: parseArgs(row.args),
    argsHash: row.args_hash,
    tier: row.risk_tier as RiskTier,
    riskSummary: row.risk_summary,
    proposedOutcome: row.proposed_outcome,
    reason: row.reason,
    status: row.status as ApprovalStatus,
    mandatory: row.mandatory === 1,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.decided_at === null ? {} : { decidedAt: row.decided_at }),
    ...(row.decided_by === null ? {} : { decidedBy: row.decided_by }),
    escalationLevel: row.escalation_level,
    ...(row.escalated_at === null ? {} : { escalatedAt: row.escalated_at }),
    idempotencyKey: row.idempotency_key,
    ...(row.bundle_id === null ? {} : { bundleId: row.bundle_id }),
  }
}

function mapToken(row: TokenRow): ScopedApprovalToken {
  return {
    runId: row.run_id,
    stepId: row.step_id,
    tool: row.tool,
    argsHash: row.args_hash,
    expiresAt: row.expires_at,
    approver: row.approver,
    signature: row.signature,
  }
}

/**
 * Durable approval persistence (HX1/HX2/HX4/HX7) over migration `0005`.
 *
 * Nothing here waits. `create`/`resolve`/`expire`/`escalate` are row writes; a
 * human decision mints a signed, single-use `ScopedApprovalToken` and the
 * execution layer later claims it with `consumeToken`.
 */
export class DurableApprovalStore implements ApprovalPort {
  private readonly db: ApprovalDatabase
  private readonly signingKey: string
  private readonly now: () => number
  private readonly tokenTtlMs: number

  constructor(options: DurableApprovalStoreOptions) {
    if (typeof options.signingKey !== 'string' || options.signingKey.trim() === '') {
      throw new FatalError('An approval signing key is required', { code: 'approval_key_missing' })
    }
    if (options.signingKey.length < 16) {
      throw new FatalError('The approval signing key is too short (16 characters minimum)', {
        code: 'approval_key_too_short',
      })
    }
    this.db = options.db
    this.signingKey = options.signingKey
    this.now = options.now ?? Date.now
    this.tokenTtlMs = options.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS
  }

  /** Idempotent on `(task_id, idempotency_key)` (HX1). */
  async create(input: ApprovalCreateInput): Promise<ApprovalRequestRecord> {
    const existing = this.findByKey(input.taskId, input.idempotencyKey)
    if (existing) return existing

    const id = newId('apr')
    try {
      this.db.tx(() => {
        this.db.run(
          `INSERT INTO approval_requests (
            id, task_id, bot_id, run_id, step_id, todo_id, tool, args, args_hash, risk_tier,
            risk_summary, proposed_outcome, reason, status, mandatory, created_at, expires_at,
            decided_at, decided_by, escalation_level, escalated_at, idempotency_key, bundle_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL, NULL, 0, NULL, ?, ?)`,
          [
            id,
            input.taskId,
            input.botId,
            input.runId ?? null,
            input.stepId ?? null,
            input.todoId ?? null,
            input.tool,
            JSON.stringify(input.args ?? null),
            input.argsHash,
            input.tier,
            input.riskSummary,
            input.proposedOutcome,
            input.reason,
            input.mandatory ? 1 : 0,
            input.createdAt,
            input.expiresAt,
            input.idempotencyKey,
            input.bundleId ?? null,
          ],
        )
      })
    } catch (error) {
      // A concurrent writer won the unique (task_id, idempotency_key) race.
      const raced = this.findByKey(input.taskId, input.idempotencyKey)
      if (raced) return raced
      throw error
    }
    return mapRequest(this.requireRow(id))
  }

  /**
   * HX3: bind a pre-flight row to the run/step that actually reached its ask.
   * Only a pending row without scope can be adopted, and only once; a row that
   * already has scope keeps it. Returns null when the row is gone or settled.
   */
  async adopt(
    requestId: string,
    scope: { readonly runId: string; readonly stepId: string; readonly todoId?: string },
  ): Promise<ApprovalRequestRecord | null> {
    const row = this.db.get<RequestRow>('SELECT * FROM approval_requests WHERE id = ?', [requestId])
    if (row === undefined || row === null || row.status !== 'pending') return null
    if (row.run_id !== null && row.step_id !== null) return mapRequest(row)
    this.db.run(
      'UPDATE approval_requests SET run_id = ?, step_id = ?, todo_id = COALESCE(?, todo_id) WHERE id = ?',
      [scope.runId, scope.stepId, scope.todoId ?? null, requestId],
    )
    return mapRequest(this.requireRow(requestId))
  }

  async get(requestId: string): Promise<ApprovalRequestRecord | null> {
    const row = this.db.get<RequestRow>('SELECT * FROM approval_requests WHERE id = ?', [requestId])
    return row ? mapRequest(row) : null
  }

  async list(filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    const clauses: string[] = []
    const params: ApprovalSqlValue[] = []
    if (filter.taskId !== undefined) {
      clauses.push('task_id = ?')
      params.push(filter.taskId)
    }
    if (filter.botId !== undefined) {
      clauses.push('bot_id = ?')
      params.push(filter.botId)
    }
    if (filter.runId !== undefined) {
      clauses.push('run_id = ?')
      params.push(filter.runId)
    }
    if (filter.status !== undefined) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter.bundleId !== undefined) {
      clauses.push('bundle_id = ?')
      params.push(filter.bundleId)
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
    return this.db
      .all<RequestRow>(`SELECT * FROM approval_requests ${where} ORDER BY created_at ASC, rowid ASC`, params)
      .map(mapRequest)
  }

  /**
   * Persists the human decision and, for `approved`, mints and stores exactly
   * one scoped token. Repeated calls return the first decision unchanged.
   */
  async resolve(
    requestId: string,
    outcome: 'approved' | 'rejected',
    decidedBy: string,
    reason?: string,
  ): Promise<ApprovalDecision> {
    const row = this.requireRow(requestId)
    const at = this.now()

    if (row.status === 'approved' || row.status === 'rejected') {
      if (row.status !== outcome) {
        throw new FatalError(`Approval request was already ${row.status}`, {
          code: 'approval_already_decided',
        })
      }
      const tokenRow = this.db.get<TokenRow | null>(
        'SELECT * FROM approval_tokens WHERE request_id = ?',
        [requestId],
      )
      return {
        requestId,
        outcome: row.status,
        decidedBy: row.decided_by ?? decidedBy,
        decidedAt: row.decided_at ?? at,
        ...(reason === undefined ? {} : { reason }),
        ...(tokenRow === undefined || tokenRow === null ? {} : { token: mapToken(tokenRow) }),
      }
    }

    if (row.status === 'expired' || row.expires_at <= at) {
      if (row.status !== 'expired') this.markExpired([row.id], at)
      throw new FatalError('Approval request has expired', { code: 'approval_expired' })
    }

    if (decidedBy.trim() === '') {
      throw new FatalError('A decision needs an approver', { code: 'approval_approver_required' })
    }

    let token: ScopedApprovalToken | undefined
    let tokenId: string | null = null
    if (outcome === 'approved') {
      if (row.run_id === null || row.step_id === null) {
        throw new FatalError('Approval request is missing the run/step scope needed for a token', {
          code: 'approval_scope_missing',
        })
      }
      token = signScopedToken(
        {
          runId: row.run_id,
          stepId: row.step_id,
          tool: row.tool,
          argsHash: row.args_hash,
          expiresAt: Math.min(row.expires_at, at + this.tokenTtlMs),
          approver: decidedBy,
        },
        this.signingKey,
      )
      tokenId = newId('atok')
    }

    this.db.tx(() => {
      this.db.run(
        `INSERT INTO approval_decisions (id, request_id, task_id, outcome, decided_by, decided_at, reason, token_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId('dec'), requestId, row.task_id, outcome, decidedBy, at, reason ?? null, tokenId],
      )
      if (token !== undefined && tokenId !== null) {
        this.db.run(
          `INSERT INTO approval_tokens (
            id, request_id, task_id, run_id, step_id, tool, args_hash, approver, issued_at, expires_at, signature, consumed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            tokenId,
            requestId,
            row.task_id,
            token.runId,
            token.stepId,
            token.tool,
            token.argsHash,
            token.approver,
            at,
            token.expiresAt,
            token.signature,
          ],
        )
      }
      this.db.run(
        `UPDATE approval_requests SET status = ?, decided_at = ?, decided_by = ?
         WHERE id = ? AND status IN ('pending', 'escalated')`,
        [outcome, at, decidedBy, requestId],
      )
    })

    return {
      requestId,
      outcome,
      decidedBy,
      decidedAt: at,
      ...(reason === undefined ? {} : { reason }),
      ...(token === undefined ? {} : { token }),
    }
  }

  /** Moves open rows past `expires_at` to `expired`. Never approves. */
  async expire(now: number, filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    const open = (await this.list(filter)).filter(
      (request) => OPEN_STATUSES.includes(request.status) && request.expiresAt <= now,
    )
    if (open.length === 0) return []
    this.markExpired(
      open.map((request) => request.id),
      now,
    )
    return open.map((request) => ({ ...request, status: 'expired', decidedAt: now, decidedBy: 'timeout' }))
  }

  /**
   * Settles every open row for one task regardless of its own clock: the task
   * finished, was cancelled, paused or failed, so the ask is moot. `keepBundles`
   * leaves unreached pre-flight rows in place for a resume.
   */
  async expireOpenForTask(
    taskId: string,
    now: number,
    options: { readonly keepBundles?: boolean } = {},
  ): Promise<readonly ApprovalRequestRecord[]> {
    const open = (await this.list({ taskId })).filter(
      (request) =>
        OPEN_STATUSES.includes(request.status) &&
        (options.keepBundles !== true || request.bundleId === undefined),
    )
    if (open.length === 0) return []
    this.markExpired(
      open.map((request) => request.id),
      now,
    )
    return open.map(
      (request): ApprovalRequestRecord => ({
        ...request,
        status: 'expired',
        decidedAt: now,
        decidedBy: 'timeout',
      }),
    )
  }

  /** Bumps the escalation level and records why. Never approves. */
  async escalate(requestId: string, reason: string): Promise<ApprovalRequestRecord> {
    const row = this.requireRow(requestId)
    if (!OPEN_STATUSES.includes(row.status as ApprovalStatus)) {
      throw new FatalError(`Approval request is not open (${row.status})`, {
        code: 'approval_not_open',
      })
    }
    const at = this.now()
    const nextReason = reason.trim() === '' ? row.reason : `${row.reason} (escalated: ${reason})`
    this.db.tx(() => {
      this.db.run(
        `UPDATE approval_requests
         SET status = 'escalated', escalation_level = escalation_level + 1, escalated_at = ?, reason = ?
         WHERE id = ? AND status IN ('pending', 'escalated')`,
        [at, nextReason, requestId],
      )
    })
    return mapRequest(this.requireRow(requestId))
  }

  /** The unclaimed token for one exact scope, or null. Used before policy. */
  findUnconsumed(
    taskId: string,
    stepId: string,
    tool: string,
    argsHash: string,
  ): StoredApprovalToken | null {
    const row = this.db.get<TokenRow>(
      `SELECT * FROM approval_tokens
       WHERE task_id = ? AND step_id = ? AND tool = ? AND args_hash = ? AND consumed_at IS NULL
       ORDER BY issued_at DESC, rowid DESC LIMIT 1`,
      [taskId, stepId, tool, argsHash],
    )
    if (!row) return null
    return {
      requestId: row.request_id,
      taskId: row.task_id,
      token: mapToken(row),
      ...(row.consumed_at === null ? {} : { consumedAt: row.consumed_at }),
    }
  }

  getToken(requestId: string): ScopedApprovalToken | null {
    const row = this.db.get<TokenRow>('SELECT * FROM approval_tokens WHERE request_id = ?', [requestId])
    return row ? mapToken(row) : null
  }

  /**
   * Verifies and atomically claims a token. The `UPDATE ... WHERE consumed_at
   * IS NULL` is the single-use gate: exactly one caller can win, so a decision
   * followed by a crash can never execute the approved call twice.
   */
  async consumeToken(
    requestId: string,
    expected: ExpectedTokenScope,
    key: string,
    now: number,
  ): Promise<TokenConsumeResult> {
    const row = this.db.get<TokenRow>('SELECT * FROM approval_tokens WHERE request_id = ?', [requestId])
    if (!row) return { ok: false, reason: 'not_found' }
    if (row.consumed_at !== null) return { ok: false, reason: 'already_consumed' }

    const token = mapToken(row)
    const verdict = verifyScopedToken(token, expected, key, now)
    if (!verdict.ok) return { ok: false, reason: verdict.reason }

    const changes = this.db.run(
      'UPDATE approval_tokens SET consumed_at = ? WHERE request_id = ? AND consumed_at IS NULL',
      [now, requestId],
    )
    if (changes !== 1) return { ok: false, reason: 'already_consumed' }
    return { ok: true, token }
  }

  private findByKey(taskId: string, idempotencyKey: string): ApprovalRequestRecord | null {
    const row = this.db.get<RequestRow>(
      'SELECT * FROM approval_requests WHERE task_id = ? AND idempotency_key = ?',
      [taskId, idempotencyKey],
    )
    return row ? mapRequest(row) : null
  }

  private requireRow(requestId: string): RequestRow {
    const row = this.db.get<RequestRow>('SELECT * FROM approval_requests WHERE id = ?', [requestId])
    if (!row) throw new FatalError(`Unknown approval request: ${requestId}`, { code: 'unknown_approval' })
    return row
  }

  private markExpired(requestIds: readonly string[], at: number): void {
    this.db.tx(() => {
      for (const requestId of requestIds) {
        this.db.run(
          `UPDATE approval_requests SET status = 'expired', decided_at = ?, decided_by = 'timeout'
           WHERE id = ? AND status IN ('pending', 'escalated')`,
          [at, requestId],
        )
      }
    })
  }
}
