import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  assertTransition,
  canTransition,
  FEATURE_FLAGS,
  FatalError,
  hashToolArgs,
  isAutonomyLevel,
  isFeatureEnabled,
  isH1BotError,
  isRiskTier,
  isTerminal,
  makeEvent,
  NeedsApprovalError,
  PERMISSION_LEVELS,
  RISK_TIERS,
  RetryableError,
} from '@h1bot/contracts'
import type {
  ApprovalOutcome,
  ApprovalRequestRecord,
  AskRequest,
  AutonomyLevel,
  BudgetLimits,
  BotId,
  BudgetUsage,
  CheckpointData,
  CheckpointId,
  CreateTaskInput,
  EventEnvelope,
  ExpectedTokenScope,
  HarnessPort,
  H1BotError,
  ModelRef,
  PermissionContext,
  PermissionLevel,
  PermissionPort,
  PolicyPort,
  PolicyVerdict,
  ProgressArtifact,
  RiskTier,
  RunId,
  RuntimePort,
  SandboxPort,
  SecretsPort,
  StandingApprovalRef,
  TaskFilter,
  TaskId,
  TaskState,
  ToolCall,
  ToolCallResult,
} from '@h1bot/contracts'
import { Redactor } from '@h1bot/safety'
import { ApprovalService } from './approvals/service.js'
import { DurableApprovalStore } from './approvals/store.js'
import type { ApprovalDatabase, ApprovalSqlValue } from './approvals/store.js'
import { SqliteAuditLog, type ModelCallAuditPayload } from './audit/audit-log.js'
import { SqliteProgressStore } from './audit/sqlite-progress.js'
import { guardProgress, progressDigest } from './progress.js'
import { DurableBudgetStore } from './budgets/durable-budget.js'
import { HarnessStepRunner } from './harness-step-runner.js'
import { MIGRATIONS } from './migrations.js'
import { MemoryService } from './memory/service.js'
import { TakeOverController, SqliteTakeOverStore } from './scheduler/take-over.js'
import type { TakeOverDecision, TakeOverLeaseRecord } from './scheduler/take-over.js'
import type { DelegationPolicySource } from './types.js'
import { TodoGraph } from './scheduler/todo-graph.js'
import { WorkspaceSnapshotter } from './snapshot.js'
import { RuntimeDatabase, type SqlValue, type VerifyReport } from './sqlite/database.js'
import type {
  ApprovalRecord,
  Bot,
  CheckpointRecord,
  CreateBotInput,
  LeaseInfo,
  RecoveryReport,
  RevertReport,
  RunResult,
  RunStatus,
  RuntimeOptions,
  RuntimeTask,
  StepContext,
  StepOutcome,
  StepRecord,
  StepRunner,
  StepState,
  TaskErrorInfo,
  TaskOverrides,
  TaskProgress,
  TodoInput,
  TodoItem,
  UpdateBotInput,
  WorkspaceSnapshotMeta,
} from './types.js'
import { newId, sleep, stableHash, stableStringify } from './util.js'

const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_MAX_STEP_ATTEMPTS = 3
const DEFAULT_LEASE_TTL_MS = 15_000
const DEFAULT_HEARTBEAT_MS = 2_000
const DEFAULT_RETRY_BASE_MS = 50
const DEFAULT_MAX_CONCURRENCY = 4

interface BotRow {
  readonly id: string
  readonly name: string
  readonly instructions: string | null
  readonly permission_level: string
  readonly model: string
  readonly created_at: number
  readonly updated_at: number
  readonly deleted_at: number | null
}

interface TaskRow {
  readonly id: string
  readonly bot_id: string
  readonly goal: string
  readonly state: string
  readonly parent_id: string | null
  readonly workspace_dir: string
  readonly permission_level: string
  readonly model: string
  readonly instructions: string | null
  readonly todos: string
  readonly attempts: number
  readonly max_attempts: number
  readonly max_step_attempts: number
  readonly step_timeout_ms: number | null
  readonly task_timeout_ms: number | null
  readonly created_at: number
  readonly updated_at: number
  readonly last_error: string | null
  readonly last_checkpoint_id: string | null
  readonly idempotency_key: string | null
  readonly lease_owner: string | null
  readonly lease_expires_at: number | null
  readonly lease_heartbeat_at: number | null
}

interface StepRow {
  readonly id: string
  readonly task_id: string
  readonly seq: number
  readonly todo_id: string | null
  readonly label: string
  readonly state: string
  readonly attempts: number
  readonly started_at: number
  readonly ended_at: number | null
  readonly error: string | null
  readonly idempotency_key: string | null
}

interface CheckpointRow {
  readonly id: string
  readonly task_id: string
  readonly step_id: string | null
  readonly label: string | null
  readonly state: string
  readonly workspace_snapshot: string | null
  readonly created_at: number
}

interface ApprovalRow {
  readonly id: string
  readonly task_id: string
  readonly request_id: string
  readonly tool_call: string
  readonly reason: string
  readonly outcome: string | null
  readonly created_at: number
  readonly resolved_at: number | null
}

interface LedgerEntry {
  readonly status: 'pending' | 'done'
  readonly result?: unknown
  readonly at: number
}

interface ActiveRun {
  readonly controller: AbortController
  readonly promise: Promise<RunResult>
}

/** Fields of `approval_requests` the legacy `ApprovalRecord` view needs. */
interface DurableApprovalRow {
  readonly id: string
  readonly task_id: string
  readonly tool: string
  readonly args: string
  readonly reason: string
  readonly status: string
  readonly created_at: number
  readonly decided_at: number | null
}

/** Everything needed to persist one durable request (HX1/HX2). */
interface RaiseApprovalParams {
  readonly task: RuntimeTask
  readonly botId: string
  readonly toolCall: ToolCall
  readonly argsHash: string
  readonly tier: RiskTier
  readonly riskSummary: string
  readonly proposedOutcome: string
  readonly reason: string
  readonly mandatory: boolean
  readonly stepId: string
  readonly todoId?: string
  /** Human a delegated child's approval must surface to (HX13). */
  readonly approvalOwner?: string
}

/**
 * What a `NeedsApprovalError` carries. `invokeTool` fills every field; a harness
 * (or test runner) may throw a bare one, so each field has a safe fallback.
 */
interface ApprovalHint {
  readonly approvalId?: string
  readonly toolCall: ToolCall
  readonly argsHash: string
  readonly tier: RiskTier
  readonly riskSummary: string
  readonly proposedOutcome: string
  readonly reason: string
  readonly mandatory: boolean
}

/**
 * Where the per-install token signing key lives now: the OS credential store,
 * reached through `SecretsPort`. It is never written to SQLite, a file, an
 * event or an export.
 */
const APPROVAL_KEY_SECRET = 'approval.signingKey'
/** The pre-move location. Read once, migrated, then deleted (L11). */
const LEGACY_APPROVAL_KEY_SETTING = 'h1bot.approval.signing_key'

/**
 * Credential-store entries the runtime owns for itself: real secrets, so they are
 * redacted and never exported, but not the user's keys to list or delete.
 */
export function isInternalSecretName(name: string): boolean {
  return name === APPROVAL_KEY_SECRET
}

/** Per-bot autonomy ladder, stored in `settings` so it survives a restart. */
const AUTONOMY_SETTING_PREFIX = 'h1bot.autonomy:'

function parseJson<T>(value: string | null, fallback: T): T {
  if (value === null) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function normalizeModel(model: ModelRef): ModelRef {
  if (!model || typeof model.provider !== 'string' || model.provider.trim() === '') {
    throw new FatalError('A model provider is required', { code: 'invalid_model' })
  }
  if (typeof model.model !== 'string' || model.model.trim() === '') {
    throw new FatalError('A model name is required', { code: 'invalid_model' })
  }
  return {
    provider: model.provider.trim(),
    model: model.model.trim(),
    ...(model.baseUrl === undefined ? {} : { baseUrl: model.baseUrl }),
  }
}

function assertPermissionLevel(level: PermissionLevel): PermissionLevel {
  if (!(PERMISSION_LEVELS as readonly string[]).includes(level)) {
    throw new FatalError(`Unknown permission level: ${String(level)}`, { code: 'invalid_permission_level' })
  }
  return level
}

function toTaskError(error: unknown): TaskErrorInfo {
  if (isH1BotError(error)) {
    return {
      kind: error.kind,
      code: error.code,
      message: error.message,
    }
  }
  if (error instanceof Error) return { kind: 'fatal', code: 'unexpected', message: error.message }
  return { kind: 'fatal', code: 'unexpected', message: String(error) }
}

function asH1BotError(error: unknown): H1BotError {
  if (isH1BotError(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  return new FatalError(message, { code: 'unexpected', cause: error })
}

/** A usable HMAC key, or a typed refusal that never echoes the value. */
function assertApprovalKey(key: string): string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new FatalError('An approval signing key is required', { code: 'approval_key_missing' })
  }
  if (key.length < 16) {
    throw new FatalError('The approval signing key is too short (16 characters minimum)', {
      code: 'approval_key_too_short',
    })
  }
  return key
}

function readApprovalHint(error: NeedsApprovalError): ApprovalHint {
  const raw =
    error.details !== null && typeof error.details === 'object'
      ? (error.details as Record<string, unknown>)
      : {}
  const call = raw.toolCall
  const toolCall: ToolCall =
    call !== null && typeof call === 'object' && 'name' in call
      ? {
          name: String((call as { name: unknown }).name),
          input: (call as { input?: unknown }).input ?? null,
        }
      : { name: typeof raw.tool === 'string' ? raw.tool : 'step', input: { reason: error.message } }
  const tier: RiskTier = isRiskTier(raw.tier) ? raw.tier : 'tier2'
  const argsHash = typeof raw.argsHash === 'string' ? raw.argsHash : hashToolArgs(toolCall.input)
  return {
    ...(typeof raw.approvalId === 'string' ? { approvalId: raw.approvalId } : {}),
    toolCall,
    argsHash,
    tier,
    riskSummary: typeof raw.riskSummary === 'string' ? raw.riskSummary : error.message,
    proposedOutcome:
      typeof raw.proposedOutcome === 'string' ? raw.proposedOutcome : `Run ${toolCall.name}`,
    reason: typeof raw.reason === 'string' ? raw.reason : error.message,
    mandatory: raw.mandatory === true || tier === 'tier3' || tier === 'tier4',
  }
}

/**
 * Durable runner (S4). Everything a task needs to survive a restart lives in
 * SQLite: explicit state, per-step checkpoints (with workspace snapshots),
 * todo progress, retries, approvals, leases and an append-only event log.
 */
export class DurableRuntime implements RuntimePort {
  private readonly db: RuntimeDatabase
  private readonly redactor: Redactor
  private readonly secrets?: SecretsPort
  private readonly snapshotter: WorkspaceSnapshotter
  private readonly harness?: HarnessPort
  private readonly permission?: PermissionPort
  private readonly policy?: PolicyPort
  private readonly stepRunner: StepRunner
  private readonly approvalDb: ApprovalDatabase
  private readonly approvalTokenTtlMs?: number
  private readonly approvalRequestTtlMs?: number
  private readonly approvalSweeps?: RuntimeOptions['approvalPolicy']
  private readonly explicitApprovalKey?: string
  /** Assigned by `start()`, once the key from the credential store is known. */
  private approvals!: DurableApprovalStore
  private approvalService!: ApprovalService
  /**
   * HMAC key for scoped tokens. Resolved by `resolveApprovalKey` before the
   * store exists and held in memory only: the durable copy is the OS credential
   * store entry `approval.signingKey` (L11).
   */
  private approvalKey = ''
  private readonly auditLog: SqliteAuditLog
  private readonly budget: DurableBudgetStore
  private readonly takeOver: TakeOverController
  private readonly progressStore: SqliteProgressStore
  private readonly memoryService: MemoryService
  private readonly budgetDefaults?: BudgetLimits
  private readonly autonomy: AutonomyLevel
  private sandbox?: SandboxPort
  private sandboxRoot?: string
  private configuredWorkspace?: (botId: string) => boolean
  private readonly delegation?: DelegationPolicySource
  readonly ownerId: string

  private readonly now: () => number
  private readonly leaseTtlMs: number
  private readonly heartbeatIntervalMs: number
  private readonly defaultMaxAttempts: number
  private readonly defaultMaxStepAttempts: number
  private readonly defaultStepTimeoutMs: number
  private readonly defaultTaskTimeoutMs: number
  private readonly retryBaseDelayMs: number
  private readonly maxConcurrency: number
  private readonly defaultPermissionLevel: PermissionLevel

  private readonly subscribers = new Map<string, Set<(event: EventEnvelope) => void>>()
  private readonly allSubscribers = new Set<(event: EventEnvelope) => void>()
  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly activeRunIds = new Map<string, string>()
  private readonly leaseLost = new Set<string>()
  private readonly heartbeats = new Set<ReturnType<typeof setInterval>>()
  private pendingEvents: EventEnvelope[] = []
  private txDepth = 0
  private closed = false

  private constructor(options: RuntimeOptions) {
    if (typeof options.dbPath !== 'string' || options.dbPath.trim() === '') {
      throw new FatalError('dbPath is required', { code: 'invalid_db_path' })
    }
    if (options.dbPath !== ':memory:' && !isAbsolute(options.dbPath) && !options.dbPath.startsWith('.')) {
      throw new FatalError('dbPath must be absolute (or :memory:)', { code: 'invalid_db_path' })
    }

    this.now = options.now ?? Date.now
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS
    this.defaultMaxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
    this.defaultMaxStepAttempts = options.maxStepAttempts ?? DEFAULT_MAX_STEP_ATTEMPTS
    this.defaultStepTimeoutMs = options.stepTimeoutMs ?? 0
    this.defaultTaskTimeoutMs = options.taskTimeoutMs ?? 0
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
    this.defaultPermissionLevel = options.defaultPermission ?? 'workspace_write'
    this.harness = options.harness
    this.permission = options.permission
    this.policy = options.policy
    this.sandbox = options.sandbox
    this.sandboxRoot = options.sandboxRoot ?? options.workspaceRoot
    this.delegation = options.delegation
    this.ownerId = options.ownerId ?? `${hostname()}:${process.pid}:${newId('run')}`
    this.secrets = options.secrets
    this.redactor = new Redactor()

    this.db = new RuntimeDatabase(options.dbPath, options.migrations ?? MIGRATIONS, {
      backup: options.backupBeforeMigration ?? true,
      now: this.now,
    })

    const baseDir =
      options.snapshotDir ??
      (options.dbPath === ':memory:'
        ? join(process.cwd(), '.h1bot-runtime-snapshots')
        : join(dirname(options.dbPath), 'runtime-snapshots'))
    this.snapshotter = new WorkspaceSnapshotter(baseDir, options.snapshotLimits ?? {})

    this.stepRunner = options.stepRunner ?? (this.harness ? new HarnessStepRunner(this.harness) : missingStepRunner())

    // Durable approvals (HX1): persistence only, no waiting. The store joins the
    // runtime's own transactions so a pause is one atomic write. The signing key
    // comes from the OS credential store, so it is resolved in `open()`, not here.
    this.approvalDb = {
      run: (sql, params) => this.db.run(sql, params),
      get: <T>(sql: string, params?: readonly ApprovalSqlValue[]) => this.db.get<T>(sql, params),
      all: <T>(sql: string, params?: readonly ApprovalSqlValue[]) => this.db.all<T>(sql, params),
      tx: <T>(fn: () => T) => this.tx(fn),
    }
    this.approvalTokenTtlMs = options.approvalPolicy?.tokenTtlMs
    this.approvalRequestTtlMs = options.approvalPolicy?.requestTtlMs
    this.approvalSweeps = options.approvalPolicy
    this.explicitApprovalKey = options.approvalKey

    // Structured audit (HX11), durable budgets (HX12) and the take-over lease.
    this.auditLog = new SqliteAuditLog(this.db, { now: this.now })
    this.budget = new DurableBudgetStore(
      {
        get: <T>(sql: string, params?: readonly SqlValue[]) => this.db.get<T>(sql, params),
        run: (sql: string, params?: readonly SqlValue[]) => this.db.run(sql, params),
        transaction: <T>(fn: () => T) => this.tx(fn),
      },
      { now: this.now },
    )
    this.takeOver = new TakeOverController(new SqliteTakeOverStore(this.db))
    // The durable progress artifact is read and rewritten once per turn (HX9).
    this.progressStore = new SqliteProgressStore(this.db)
    // M1/FB8: inert unless the feature flag is on; each bot opts in separately.
    this.memoryService = new MemoryService({
      db: this.db,
      redactor: this.redactor,
      enabled: isFeatureEnabled(FEATURE_FLAGS.memory, options.features),
      now: this.now,
      ...options.memory,
    })
    this.budgetDefaults = options.budgetLimits
    this.autonomy = options.autonomy ?? 'act_within_limits'
  }

  /**
   * HX6: attach the per-bot sandbox after open. The durable sandbox store needs
   * the runtime's own database handle, so a boot sequence that opens the runtime
   * first (`startLocalServer`) attaches it here, before any work runs.
   *
   * `hasConfiguredWorkspace` answers whether a bot has a folder of its own. Such
   * a bot keeps that folder; the managed sandbox is for bots without one.
   */
  attachSandbox(
    sandbox: SandboxPort,
    root?: string,
    hasConfiguredWorkspace?: (botId: string) => boolean,
  ): void {
    this.sandbox = sandbox
    if (root !== undefined) this.sandboxRoot = root
    if (hasConfiguredWorkspace !== undefined) this.configuredWorkspace = hasConfiguredWorkspace
  }

  /**
   * The token signing key is per install (L11).
   *
   * Resolution order: an explicit key (tests), a key left in `settings` by an
   * earlier build, then the OS credential store via `SecretsPort` under
   * `approval.signingKey`, then one generated for this process and held in
   * memory. The key is never written to SQLite, a file, an event or an export.
   *
   * The legacy row is migrated into the store once and then deleted, so tokens
   * signed before the upgrade still verify after it. When no store can accept the
   * key (read-only source, locked keychain) the row is left in place: it is the
   * only durable copy, and deleting it would rotate the key on every restart.
   */
  private async resolveApprovalKey(explicit?: string): Promise<string> {
    if (explicit !== undefined) return assertApprovalKey(explicit)
    const legacy = this.readLegacyApprovalKey()

    // 1. A key left on disk by an earlier build wins, and moves into the store so
    //    tokens minted before the upgrade keep verifying after it.
    if (legacy !== null && legacy.length >= 16) {
      this.redactor.registerSecret(APPROVAL_KEY_SECRET, legacy)
      if (await this.storeApprovalKey(legacy)) this.deleteLegacyApprovalKey(legacy)
      return assertApprovalKey(legacy)
    }

    // 2. The OS credential store. A read-only or locked store yields no key.
    const stored = await this.readStoredApprovalKey()
    if (stored !== null) {
      this.redactor.registerSecret(APPROVAL_KEY_SECRET, stored)
      return assertApprovalKey(stored)
    }

    // 3. First use: generate once and persist when a store can take it. Without
    //    one the key lives for this process only and never touches disk.
    const key = randomBytes(32).toString('hex')
    await this.storeApprovalKey(key)
    this.redactor.registerSecret(APPROVAL_KEY_SECRET, key)
    return assertApprovalKey(key)
  }

  /**
   * A store failure is not fatal: a read-only source (the dev `.env`) or a
   * locked keychain still yields a usable process key, and the run continues
   * without ever writing the key to disk.
   */
  private async readStoredApprovalKey(): Promise<string | null> {
    if (this.secrets === undefined) return null
    try {
      const stored = await this.secrets.get(APPROVAL_KEY_SECRET)
      return stored !== null && stored.length >= 16 ? stored : null
    } catch {
      return null
    }
  }

  /** True only when the store accepted the write. */
  private async storeApprovalKey(key: string): Promise<boolean> {
    if (this.secrets === undefined) return false
    try {
      await this.secrets.set(APPROVAL_KEY_SECRET, key)
      return true
    } catch {
      return false
    }
  }

  /** The pre-L11 `settings` row, read at most once per open. */
  private readLegacyApprovalKey(): string | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      LEGACY_APPROVAL_KEY_SETTING,
    ])
    return row?.value ?? null
  }

  /** Migration is complete once the store holds the key; drop the disk copy. */
  private deleteLegacyApprovalKey(legacy: string | null): void {
    if (legacy === null) return
    this.tx(() => {
      this.db.run('DELETE FROM settings WHERE key = ?', [LEGACY_APPROVAL_KEY_SETTING])
    })
    // A plain DELETE leaves the old bytes in free pages, where a file scan still
    // finds them. Overwrite the freed space, then checkpoint the WAL so the
    // pre-delete image is not left in `-wal` either.
    this.db.exec('PRAGMA secure_delete = ON')
    this.db.exec('VACUUM')
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  /**
   * A key for a second store over the runtime's own database (the local server's
   * approval service), so both sign and verify with the same bytes. Read-only:
   * it never re-reads or writes the database.
   */
  get approvalSigningKey(): string {
    return this.approvalKey
  }

  /** Opens the database, applies safe migrations, resolves the key and redacts. */
  static async open(options: RuntimeOptions): Promise<DurableRuntime> {
    const runtime = new DurableRuntime(options)
    await runtime.start()
    return runtime
  }

  /**
   * Finish construction once the key is known: the approval stores need it, and
   * `open` is the only async entry point.
   */
  private async start(): Promise<void> {
    this.approvalKey = await this.resolveApprovalKey(this.explicitApprovalKey)
    this.approvals = new DurableApprovalStore({
      db: this.approvalDb,
      signingKey: this.approvalKey,
      now: this.now,
      ...(this.approvalTokenTtlMs === undefined ? {} : { tokenTtlMs: this.approvalTokenTtlMs }),
    })
    this.approvalService = new ApprovalService({
      store: this.approvals,
      db: this.approvalDb,
      now: this.now,
      ...(this.approvalRequestTtlMs === undefined
        ? {}
        : { requestTtlMs: this.approvalRequestTtlMs }),
      ...(this.approvalSweeps === undefined ? {} : { sweeps: this.approvalSweeps }),
    })
    await this.refreshRedaction()
  }

  /**
   * Register every stored secret value with the shared S6 redactor. Values are
   * held in memory only; names are enough for the source label.
   */
  private async refreshRedaction(): Promise<void> {
    if (this.secrets === undefined) return
    const names = await this.secrets.list()
    for (const name of names) {
      try {
        this.redactor.registerSecret(name, await this.secrets.get(name))
      } catch {
        // A missing credential must not stop the runtime from opening.
      }
    }
  }

  /**
   * Register a value that was saved while the app was already running, so the
   * next event, approval or ledger write is scrubbed. Memory only.
   */
  rememberSecret(name: string, value: unknown): void {
    this.redactor.registerSecret(name, value)
  }

  // ------------------------------------------------------------------ lifecycle

  get dbPath(): string {
    return this.db.path
  }

  get lastBackupPath(): string | null {
    return this.db.lastBackup
  }

  /**
   * Synchronous SQLite handle for stores owned by the same process (S8
   * automation persistence). Callers must not close it or run migrations.
   */
  get database(): RuntimeDatabase {
    return this.db
  }

  /**
   * Per-bot memory (M1/FB8). Reads and writes are inert unless the runtime was
   * opened with the `memory` flag and the bot has opted in.
   */
  get memory(): MemoryService {
    return this.memoryService
  }

  verify(): VerifyReport {
    return this.db.verify()
  }

  appliedMigrations(): readonly string[] {
    return this.db.appliedMigrations().map((migration) => migration.name)
  }

  backup(label = 'manual'): string | null {
    return this.db.backup(label)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    // A run blocked on approval is not abortable through the controller, so its
    // lease heartbeat would otherwise keep firing against a closed database.
    for (const timer of this.heartbeats) clearInterval(timer)
    this.heartbeats.clear()
    for (const run of this.activeRuns.values()) run.controller.abort('closed')
    this.activeRuns.clear()
    this.releaseAllLeases()
    this.db.close()
  }

  // ---------------------------------------------------------------------- tx/events

  private tx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    this.txDepth = 1
    try {
      const result = fn()
      this.db.exec('COMMIT')
      this.txDepth = 0
      this.flushEvents()
      return result
    } catch (error) {
      this.txDepth = 0
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // SQLite may already have rolled back.
      }
      this.pendingEvents = []
      throw error
    }
  }

  private flushEvents(): void {
    const events = this.pendingEvents
    this.pendingEvents = []
    for (const event of events) {
      const handlers = this.subscribers.get(event.taskId)
      if (handlers) {
        for (const handler of handlers) handler(event)
      }
      for (const handler of this.allSubscribers) {
        try {
          handler(event)
        } catch {
          // One broken observer must not stop the event log or other observers.
        }
      }
    }
  }

  private emitUnsafe(taskId: string, type: string, payload: unknown, ts?: number): EventEnvelope {
    const task = this.requireTask(taskId)
    const row = this.db.get<{ max_seq: number | null }>(
      'SELECT MAX(seq) AS max_seq FROM events WHERE task_id = ?',
      [taskId],
    )
    const seq = (row?.max_seq ?? 0) + 1
    const event = makeEvent(
      {
        taskId,
        botId: task.botId,
        type,
        payload: this.redactor.redact(payload),
        ...(ts === undefined ? {} : { ts }),
      },
      seq,
    )
    this.db.run(
      'INSERT INTO events (id, task_id, bot_id, seq, type, ts, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [event.id, event.taskId, event.botId, event.seq, event.type, event.ts, JSON.stringify(event.payload)],
    )
    this.pendingEvents.push(event)
    return event
  }

  /** Append a durable event (used internally and by step runners). Returns the envelope. */
  publish(taskId: TaskId, type: string, payload: unknown, ts?: number): EventEnvelope {
    return this.tx(() => this.emitUnsafe(taskId, type, payload, ts))
  }

  /**
   * `RuntimePort.appendEvent`: append a component-owned domain event
   * (automation, S8) to the task's durable history. The runtime owns `id`,
   * `seq` and `ts`, redacts known secrets, persists the row and then notifies
   * subscribers. Unknown tasks and non-JSON payloads are rejected before any
   * row is written.
   */
  async appendEvent(taskId: TaskId, type: string, payload: unknown): Promise<void> {
    this.publish(taskId, requireEventType(type), requireEventPayload(payload))
  }

  async history(taskId: TaskId, sinceSeq = 0): Promise<EventEnvelope[]> {
    this.requireTask(taskId)
    const rows = this.db.all<{
      id: string
      task_id: string
      bot_id: string
      seq: number
      type: string
      ts: number
      payload: string
    }>('SELECT id, task_id, bot_id, seq, type, ts, payload FROM events WHERE task_id = ? AND seq > ? ORDER BY seq ASC', [
      taskId,
      sinceSeq,
    ])
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      botId: row.bot_id,
      seq: row.seq,
      type: row.type,
      ts: row.ts,
      payload: parseJson<unknown>(row.payload, null),
    }))
  }

  subscribe(taskId: TaskId, handler: (event: EventEnvelope) => void): () => void {
    let handlers = this.subscribers.get(taskId)
    if (!handlers) {
      handlers = new Set()
      this.subscribers.set(taskId, handlers)
    }
    handlers.add(handler)
    return () => {
      handlers?.delete(handler)
    }
  }

  /**
   * Observe every persisted event, including tasks created after this call.
   * Used by the automation service so event triggers see interactive and
   * automation-created work without polling task ids. Listeners must not throw;
   * a failing listener is isolated from the others.
   */
  subscribeAll(handler: (event: EventEnvelope) => void): () => void {
    this.allSubscribers.add(handler)
    return () => {
      this.allSubscribers.delete(handler)
    }
  }

  // ------------------------------------------------------------------------ bots

  async createBot(input: CreateBotInput, options: { maxBots?: number } = {}): Promise<Bot> {
    const name = input.name?.trim()
    if (!name) throw new FatalError('Bot name is required', { code: 'invalid_bot_name' })
    const permissionLevel = assertPermissionLevel(input.permissionLevel ?? this.defaultPermissionLevel)
    const model = normalizeModel(input.model)
    return this.tx(() => {
      if (options.maxBots !== undefined) {
        const used = this.db.get<{ count: number }>(
          'SELECT COUNT(*) AS count FROM bots WHERE deleted_at IS NULL',
        )?.count
        if ((used ?? 0) >= options.maxBots) {
          throw new FatalError(`Bot limit reached (${options.maxBots})`, { code: 'bot_limit_reached' })
        }
      }
      const now = this.now()
      const id = newId('bot')
      this.db.run(
        'INSERT INTO bots (id, name, instructions, permission_level, model, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
        [
          id,
          name,
          input.instructions ?? null,
          permissionLevel,
          JSON.stringify(model),
          now,
          now,
        ],
      )
      return this.requireBot(id, false)
    })
  }

  async getBot(botId: string): Promise<Bot | null> {
    const row = this.db.get<BotRow>('SELECT * FROM bots WHERE id = ?', [botId])
    return row ? this.mapBot(row) : null
  }

  async listBots(options: { includeDeleted?: boolean } = {}): Promise<Bot[]> {
    const sql = options.includeDeleted
      ? 'SELECT * FROM bots ORDER BY created_at ASC'
      : 'SELECT * FROM bots WHERE deleted_at IS NULL ORDER BY created_at ASC'
    return this.db.all<BotRow>(sql).map((row) => this.mapBot(row))
  }

  async updateBot(botId: string, patch: UpdateBotInput): Promise<Bot> {
    return this.tx(() => {
      const current = this.requireBot(botId, false)
      const name = patch.name === undefined ? current.name : patch.name.trim()
      if (!name) throw new FatalError('Bot name is required', { code: 'invalid_bot_name' })
      const instructions =
        patch.instructions === undefined
          ? current.instructions ?? null
          : patch.instructions === null
            ? null
            : patch.instructions
      const permissionLevel =
        patch.permissionLevel === undefined
          ? current.permissionLevel
          : assertPermissionLevel(patch.permissionLevel)
      const model = patch.model === undefined ? current.model : normalizeModel(patch.model)
      this.db.run(
        'UPDATE bots SET name = ?, instructions = ?, permission_level = ?, model = ?, updated_at = ? WHERE id = ?',
        [name, instructions, permissionLevel, JSON.stringify(model), this.now(), botId],
      )
      return this.requireBot(botId, false)
    })
  }

  /** Soft delete: tasks and event history stay readable (PRD expiry rule). */
  async deleteBot(botId: string): Promise<Bot> {
    return this.tx(() => {
      this.requireBot(botId, false)
      this.db.run('UPDATE bots SET deleted_at = ?, updated_at = ? WHERE id = ?', [this.now(), this.now(), botId])
      return this.requireBot(botId, false)
    })
  }

  private mapBot(row: BotRow): Bot {
    return {
      id: row.id,
      name: row.name,
      permissionLevel: row.permission_level as PermissionLevel,
      model: parseJson<ModelRef>(row.model, { provider: 'unknown', model: 'unknown' }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.instructions === null ? {} : { instructions: row.instructions }),
      ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at }),
    }
  }

  private requireBot(botId: string, activeOnly = true): Bot {
    const row = this.db.get<BotRow>('SELECT * FROM bots WHERE id = ?', [botId])
    if (!row) throw new FatalError(`Unknown bot: ${botId}`, { code: 'unknown_bot' })
    if (activeOnly && row.deleted_at !== null) {
      throw new FatalError(`Bot has been deleted: ${botId}`, { code: 'bot_deleted' })
    }
    return this.mapBot(row)
  }

  // ----------------------------------------------------------------------- tasks

  async createTask(input: CreateTaskInput, overrides: TaskOverrides = {}): Promise<RuntimeTask> {
    return this.tx(() => this.createTaskUnsafe(input, overrides))
  }

  private createTaskUnsafe(input: CreateTaskInput, overrides: TaskOverrides): RuntimeTask {
    const bot = this.requireBot(input.botId)
    const goal = input.goal?.trim()
    if (!goal) throw new FatalError('Task goal is required', { code: 'invalid_goal' })
    if (!isAbsolute(input.workspaceDir)) {
      throw new FatalError('workspaceDir must be an absolute path', { code: 'invalid_workspace' })
    }
    const permissionLevel = assertPermissionLevel(input.permissionLevel)
    const model = normalizeModel(input.model)

    if (input.idempotencyKey !== undefined) {
      const existing = this.db.get<TaskRow>('SELECT * FROM tasks WHERE idempotency_key = ?', [
        input.idempotencyKey,
      ])
      if (existing) return this.mapTask(existing)
    }

    const maxAttempts = overrides.maxAttempts ?? this.defaultMaxAttempts
    const maxStepAttempts = overrides.maxStepAttempts ?? this.defaultMaxStepAttempts
    const stepTimeoutMs = overrides.stepTimeoutMs ?? this.defaultStepTimeoutMs
    const taskTimeoutMs = overrides.taskTimeoutMs ?? this.defaultTaskTimeoutMs
    if (maxAttempts < 1 || maxStepAttempts < 1) {
      throw new FatalError('Attempt caps must be at least 1', { code: 'invalid_attempt_cap' })
    }

    const todos = overrides.todos
      ? this.normalizeTodos(overrides.todos)
      : [{ id: newId('todo'), title: goal, status: 'pending' as const }]

    const now = this.now()
    const id = newId('task')
    this.db.run(
      `INSERT INTO tasks (
        id, bot_id, goal, state, parent_id, workspace_dir, permission_level, model, instructions,
        todos, attempts, max_attempts, max_step_attempts, step_timeout_ms, task_timeout_ms,
        created_at, updated_at, last_error, last_checkpoint_id, idempotency_key,
        lease_owner, lease_expires_at, lease_heartbeat_at
      ) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL)`,
      [
        id,
        bot.id,
        goal,
        input.parentId ?? null,
        resolve(input.workspaceDir),
        permissionLevel,
        JSON.stringify(model),
        overrides.instructions ?? input.instructions ?? null,
        JSON.stringify(todos),
        maxAttempts,
        maxStepAttempts,
        stepTimeoutMs > 0 ? stepTimeoutMs : null,
        taskTimeoutMs > 0 ? taskTimeoutMs : null,
        now,
        now,
        input.idempotencyKey ?? null,
      ],
    )
    this.writeBudgetLimits(id, overrides.budgetLimits)
    this.emitUnsafe(id, 'task.created', {
      goal,
      botId: bot.id,
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
    })
    return this.requireTask(id)
  }

  async getTask(taskId: TaskId): Promise<RuntimeTask | null> {
    const row = this.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId])
    return row ? this.mapTask(row) : null
  }

  async listTasks(filter: TaskFilter = {}): Promise<RuntimeTask[]> {
    const clauses: string[] = []
    const params: Array<string | number | null> = []
    if (filter.botId !== undefined) {
      clauses.push('bot_id = ?')
      params.push(filter.botId)
    }
    if (filter.state !== undefined) {
      clauses.push('state = ?')
      params.push(filter.state)
    }
    if (filter.parentId !== undefined) {
      clauses.push('parent_id = ?')
      params.push(filter.parentId)
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
    const rows = this.db.all<TaskRow>(`SELECT * FROM tasks ${where} ORDER BY created_at ASC`, params)
    return rows.map((row) => this.mapTask(row))
  }

  async transition(taskId: TaskId, to: TaskState): Promise<RuntimeTask> {
    const from = this.requireTask(taskId).state
    const task = this.tx(() => this.transitionUnsafe(taskId, to))
    // A move that ends or parks the attempt makes its unanswered asks moot
    // (S10 D2). A resume keeps un-reached pre-flight rows for the next run.
    if (to === 'running' && from === 'waiting_approval') {
      // HX8 continues independent steps while another waits for a human, so a
      // durable open ask must survive here; only an event whose in-memory gate
      // died with the last process is expired.
      await this.expireStaleApprovals(taskId, 'resumed', { onlyEvents: true })
    } else if (to === 'done' || to === 'cancelled' || to === 'failed' || to === 'paused') {
      await this.expireStaleApprovals(taskId, `task_${to}`)
    }
    return task
  }

  private transitionUnsafe(taskId: string, to: TaskState, error?: TaskErrorInfo): RuntimeTask {
    const task = this.requireTask(taskId)
    assertTransition(task.state, to)
    const startingNewAttempt = to === 'running' && (task.state === 'queued' || task.state === 'failed')
    const attempts = startingNewAttempt ? task.attempts + 1 : task.attempts
    const safeError =
      error === undefined
        ? undefined
        : { ...error, message: this.redactor.redactText(error.message) }
    const lastError =
      to === 'running'
        ? null
        : safeError !== undefined
          ? JSON.stringify(safeError)
          : task.lastError !== undefined
            ? JSON.stringify(task.lastError)
            : null
    this.db.run('UPDATE tasks SET state = ?, attempts = ?, updated_at = ?, last_error = ? WHERE id = ?', [
      to,
      attempts,
      this.now(),
      lastError,
      taskId,
    ])
    this.emitUnsafe(taskId, 'task.state', { from: task.state, to })
    this.auditLog.append({
      taskId,
      type: 'state_change',
      payload: {
        from: task.state,
        to,
        ...(error === undefined ? {} : { reason: error.code }),
      },
    })
    if (to === 'done') this.emitUnsafe(taskId, 'task.done', { attempts })
    if (to === 'cancelled') this.emitUnsafe(taskId, 'task.cancelled', { from: task.state })
    return this.requireTask(taskId)
  }

  private async failTask(taskId: string, error: unknown): Promise<RuntimeTask> {
    const task = this.requireTask(taskId)
    if (isTerminal(task.state)) return task
    const info = toTaskError(error)
    const failed = this.tx(() => {
      this.db.run("UPDATE steps SET state = 'failed', ended_at = ? WHERE task_id = ? AND state = 'running'", [
        this.now(),
        taskId,
      ])
      if (!canTransition(task.state, 'failed')) return this.requireTask(taskId)
      return this.transitionUnsafe(taskId, 'failed', info)
    })
    // Failing is a terminal move for this attempt: nothing may stay approvable.
    await this.expireStaleApprovals(taskId, 'task_failed')
    return failed
  }

  private mapTask(row: TaskRow): RuntimeTask {
    const task: RuntimeTask = {
      id: row.id,
      botId: row.bot_id,
      goal: row.goal,
      state: row.state as TaskState,
      workspaceDir: row.workspace_dir,
      permissionLevel: row.permission_level as PermissionLevel,
      model: parseJson<ModelRef>(row.model, { provider: 'unknown', model: 'unknown' }),
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      todos: parseJson<TodoItem[]>(row.todos, []),
      maxStepAttempts: row.max_step_attempts,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.parent_id === null ? {} : { parentId: row.parent_id }),
      ...(row.instructions === null ? {} : { instructions: row.instructions }),
      ...(row.last_error === null ? {} : { lastError: parseJson<TaskErrorInfo>(row.last_error, { kind: 'fatal', message: 'unknown' }) }),
      ...(row.last_checkpoint_id === null ? {} : { lastCheckpointId: row.last_checkpoint_id }),
      ...(row.step_timeout_ms === null ? {} : { stepTimeoutMs: row.step_timeout_ms }),
      ...(row.task_timeout_ms === null ? {} : { taskTimeoutMs: row.task_timeout_ms }),
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
      ...(row.lease_owner === null || row.lease_expires_at === null || row.lease_heartbeat_at === null
        ? {}
        : {
            lease: {
              owner: row.lease_owner,
              expiresAt: row.lease_expires_at,
              heartbeatAt: row.lease_heartbeat_at,
            },
          }),
    }
    const limits = this.readBudgetLimits(row.id)
    return limits === undefined ? task : { ...task, budgetLimits: limits }
  }

  private requireTask(taskId: string): RuntimeTask {
    const row = this.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId])
    if (!row) throw new FatalError(`Unknown task: ${taskId}`, { code: 'unknown_task' })
    return this.mapTask(row)
  }

  // ----------------------------------------------------------------------- todos

  async getTodos(taskId: TaskId): Promise<readonly TodoItem[]> {
    return this.requireTask(taskId).todos
  }

  async setTodos(taskId: TaskId, todos: readonly TodoInput[]): Promise<RuntimeTask> {
    return this.tx(() => {
      const task = this.requireTask(taskId)
      if (task.state === 'running' && this.activeRuns.has(taskId)) {
        throw new FatalError('Cannot replace the todo list while the task is running', {
          code: 'task_running',
        })
      }
      this.saveTodosUnsafe(taskId, this.normalizeTodos(todos))
      return this.requireTask(taskId)
    })
  }

  addTodo(taskId: TaskId, input: TodoInput): TodoItem {
    return this.tx(() => {
      const task = this.requireTask(taskId)
      const [todo] = this.normalizeTodos([input])
      if (!todo) throw new FatalError('Todo is required', { code: 'invalid_todo' })
      this.saveTodosUnsafe(taskId, [...task.todos, todo])
      return todo
    })
  }

  private saveTodosUnsafe(taskId: string, todos: readonly TodoItem[]): void {
    this.db.run('UPDATE tasks SET todos = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(todos),
      this.now(),
      taskId,
    ])
    this.emitUnsafe(taskId, 'todo.updated', { todos })
  }

  /** Per-task limits live in `settings`, so no schema change was needed (HX12). */
  private writeBudgetLimits(taskId: string, limits: BudgetLimits | undefined): void {
    if (limits === undefined) return
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [`budget.limits:${taskId}`, JSON.stringify(limits), this.now()],
    )
  }

  private readBudgetLimits(taskId: string): BudgetLimits | undefined {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      `budget.limits:${taskId}`,
    ])
    if (!row) return undefined
    const parsed = parseJson<BudgetLimits | null>(row.value, null)
    return parsed ?? undefined
  }

  private normalizeTodos(inputs: readonly TodoInput[]): TodoItem[] {
    const seen = new Set<string>()
    return inputs.map((input) => {
      const title = input.title?.trim()
      if (!title) throw new FatalError('Todo title is required', { code: 'invalid_todo' })
      const id = input.id?.trim() || newId('todo')
      if (seen.has(id)) throw new FatalError(`Duplicate todo id: ${id}`, { code: 'duplicate_todo' })
      seen.add(id)
      return {
        id,
        title,
        status: input.status ?? 'pending',
        ...(input.detail === undefined ? {} : { detail: input.detail }),
        ...(input.dependsOn === undefined ? {} : { dependsOn: [...input.dependsOn] }),
        ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      }
    })
  }

  private applyStepOutcome(todos: readonly TodoItem[], completed: TodoItem, updates?: readonly TodoInput[]): TodoItem[] {
    const merged = new Map(todos.map((todo) => [todo.id, todo]))
    for (const update of updates ?? []) {
      const title = update.title?.trim()
      const id = update.id?.trim() || newId('todo')
      if (!title) throw new FatalError('Todo title is required', { code: 'invalid_todo' })
      const existing = merged.get(id)
      merged.set(id, {
        id,
        title,
        status: update.status ?? existing?.status ?? 'pending',
        ...(update.detail === undefined ? (existing?.detail === undefined ? {} : { detail: existing.detail }) : { detail: update.detail }),
      })
    }
    const output = [...merged.values()].map((todo) =>
      todo.id === completed.id && todo.status !== 'skipped' ? { ...todo, status: 'done' as const } : todo,
    )
    return output
  }

  // -------------------------------------------------------------------- checkpoints

  async checkpoint(
    taskId: TaskId,
    data: CheckpointData,
    options: { snapshotWorkspace?: boolean } = {},
  ): Promise<{ checkpointId: CheckpointId }> {
    const task = this.requireTask(taskId)
    const checkpointId = newId('cp')
    let snapshot: WorkspaceSnapshotMeta | undefined
    if (options.snapshotWorkspace) {
      snapshot = this.snapshotter.capture(task.workspaceDir, checkpointId, this.now())
    }
    this.tx(() => {
      this.db.run(
        'INSERT INTO checkpoints (id, task_id, step_id, label, state, workspace_snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          checkpointId,
          taskId,
          data.stepId ?? null,
          data.label ?? null,
          JSON.stringify(data.state ?? null),
          snapshot === undefined ? null : JSON.stringify(snapshot),
          this.now(),
        ],
      )
      this.db.run('UPDATE tasks SET last_checkpoint_id = ?, updated_at = ? WHERE id = ?', [
        checkpointId,
        this.now(),
        taskId,
      ])
      this.emitUnsafe(taskId, 'checkpoint.saved', {
        checkpointId,
        ...(data.stepId === undefined ? {} : { stepId: data.stepId }),
        ...(data.label === undefined ? {} : { label: data.label }),
        state: data.state,
        ...(snapshot === undefined ? {} : { snapshot: { files: snapshot.files, bytes: snapshot.bytes } }),
      })
    })
    return { checkpointId }
  }

  getCheckpoint(checkpointId: CheckpointId): CheckpointRecord | null {
    const row = this.db.get<CheckpointRow>('SELECT * FROM checkpoints WHERE id = ?', [checkpointId])
    return row ? this.mapCheckpoint(row) : null
  }

  async listCheckpoints(taskId: TaskId): Promise<CheckpointRecord[]> {
    this.requireTask(taskId)
    return this.db
      .all<CheckpointRow>('SELECT * FROM checkpoints WHERE task_id = ? ORDER BY created_at ASC, rowid ASC', [
        taskId,
      ])
      .map((row) => this.mapCheckpoint(row))
  }

  private mapCheckpoint(row: CheckpointRow): CheckpointRecord {
    return {
      id: row.id,
      taskId: row.task_id,
      state: parseJson<unknown>(row.state, null),
      createdAt: row.created_at,
      ...(row.step_id === null ? {} : { stepId: row.step_id }),
      ...(row.label === null ? {} : { label: row.label }),
      ...(row.workspace_snapshot === null
        ? {}
        : { snapshot: parseJson<WorkspaceSnapshotMeta | undefined>(row.workspace_snapshot, undefined) }),
    }
  }

  /** Restores workspace + todo progress from a checkpoint (R10). */
  async revert(taskId: TaskId, checkpointId: CheckpointId): Promise<RevertReport> {
    if (this.activeRuns.has(taskId)) {
      throw new FatalError('Pause the task before reverting it', { code: 'task_running' })
    }
    const checkpoint = this.getCheckpoint(checkpointId)
    if (!checkpoint || checkpoint.taskId !== taskId) {
      throw new FatalError(`Unknown checkpoint ${checkpointId} for task ${taskId}`, {
        code: 'unknown_checkpoint',
      })
    }
    if (!checkpoint.snapshot) {
      throw new FatalError('This checkpoint has no workspace snapshot', {
        code: 'checkpoint_without_snapshot',
      })
    }
    const result = this.snapshotter.restore(checkpoint.snapshot)
    this.tx(() => {
      const state = checkpoint.state
      if (state !== null && typeof state === 'object' && 'todos' in state) {
        const todos = (state as { todos?: unknown }).todos
        if (Array.isArray(todos)) {
          const restored = todos.filter(
            (item): item is TodoItem =>
              item !== null && typeof item === 'object' && 'id' in item && 'title' in item,
          )
          this.db.run('UPDATE tasks SET todos = ?, last_checkpoint_id = ?, updated_at = ? WHERE id = ?', [
            JSON.stringify(restored),
            checkpointId,
            this.now(),
            taskId,
          ])
        }
      }
      this.emitUnsafe(taskId, 'checkpoint.reverted', {
        checkpointId,
        restored: result.restored,
        removed: result.removed,
      })
    })
    return { taskId, checkpointId, restored: result.restored, removed: result.removed }
  }

  // ------------------------------------------------------------------- leases (R12/R13)

  acquireLease(
    taskId: TaskId,
    options: { owner?: string; ttlMs?: number } = {},
  ): boolean {
    const owner = options.owner ?? this.ownerId
    const ttl = options.ttlMs ?? this.leaseTtlMs
    const now = this.now()
    const changes = this.db.run(
      `UPDATE tasks SET lease_owner = ?, lease_expires_at = ?, lease_heartbeat_at = ?
       WHERE id = ? AND (lease_owner IS NULL OR lease_owner = ? OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
      [owner, now + ttl, now, taskId, owner, now],
    )
    return changes === 1
  }

  renewLease(taskId: TaskId, ttlMs?: number): boolean {
    const now = this.now()
    const ttl = ttlMs ?? this.leaseTtlMs
    const changes = this.db.run(
      'UPDATE tasks SET lease_expires_at = ?, lease_heartbeat_at = ? WHERE id = ? AND lease_owner = ?',
      [now + ttl, now, taskId, this.ownerId],
    )
    return changes === 1
  }

  releaseLease(taskId: TaskId): void {
    this.db.run(
      'UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL, lease_heartbeat_at = NULL WHERE id = ? AND lease_owner = ?',
      [taskId, this.ownerId],
    )
  }

  getLease(taskId: TaskId): LeaseInfo | null {
    return this.requireTask(taskId).lease ?? null
  }

  private releaseAllLeases(): void {
    this.db.run(
      'UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL, lease_heartbeat_at = NULL WHERE lease_owner = ?',
      [this.ownerId],
    )
  }

  /** Reclaims running tasks whose lease expired or whose local owner died. */
  reclaimStale(): TaskId[] {
    const now = this.now()
    const rows = this.db.all<TaskRow>("SELECT * FROM tasks WHERE state = 'running'")
    const reclaimed: TaskId[] = []
    for (const row of rows) {
      const expired = row.lease_expires_at === null || row.lease_expires_at <= now
      const deadOwner = row.lease_owner === null ? true : !this.isOwnerAlive(row.lease_owner)
      if (!expired && !deadOwner) continue
      this.tx(() => {
        this.db.run(
          'UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL, lease_heartbeat_at = NULL WHERE id = ?',
          [row.id],
        )
        this.emitUnsafe(row.id, 'diagnostic', {
          reason: 'stale_process_recovered',
          previousOwner: row.lease_owner,
          expired,
        })
      })
      reclaimed.push(row.id)
    }
    return reclaimed
  }

  private isOwnerAlive(owner: string): boolean {
    const [host, pidRaw] = owner.split(':')
    if (host !== hostname()) return true
    const pid = Number(pidRaw)
    if (!Number.isInteger(pid) || pid <= 0) return true
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  async recoverInterrupted(): Promise<RecoveryReport> {
    const reclaimed = this.reclaimStale()
    // Boot sweep first: a request whose own clock ran out is already dead, and
    // may have been what parked the task before the previous process died.
    await this.sweepApprovals()
    const running = await this.listTasks({ state: 'running' })
    const queued = await this.listTasks({ state: 'queued' })
    const waiting = await this.listTasks({ state: 'waiting_approval' })
    const resumable = [...running.map((task) => task.id), ...queued.map((task) => task.id)]
    // A parked task stays parked: resuming it re-runs the paused step, which asks
    // again (HX2), and the ask raised after the restart is the one the window
    // shows. The old card is settled by the move that follows the resume (S10 D2).
    return { reclaimed, resumable, waitingApproval: waiting.map((task) => task.id) }
  }

  // ----------------------------------------------------------------- approvals

  /**
   * Records the human decision and mints the scoped token (HX7). It executes
   * nothing: `runTask` claims the token and resumes the paused step, so a crash
   * right after the decision loses no work and runs nothing twice.
   */
  async approve(
    taskId: TaskId,
    requestId: string,
    outcome: ApprovalOutcome,
    decidedBy = 'human',
    reason?: string,
  ): Promise<void> {
    this.requireTask(taskId)
    const request = await this.approvals.get(requestId)
    if (!request || request.taskId !== taskId) {
      // An ask that only ever lived in the in-core gate dies with its process.
      // It is expired, not unknown: the window must settle the card.
      if (this.approvalEventExists(taskId, requestId)) {
        await this.expireStaleApprovals(taskId, 'approval_expired', { onlyEvents: true })
        throw new FatalError('Approval request has expired', { code: 'approval_expired' })
      }
      throw new FatalError(`Unknown approval request: ${requestId}`, { code: 'unknown_approval' })
    }
    if (request.status === 'approved' || request.status === 'rejected') {
      if (request.status !== outcome) {
        throw new FatalError('Approval request was already resolved differently', {
          code: 'approval_already_resolved',
        })
      }
      return
    }
    if (request.status === 'expired') {
      throw new FatalError('Approval request has expired', { code: 'approval_expired' })
    }

    const decision = await this.approvalService.decide(requestId, outcome, decidedBy, reason)
    this.publish(taskId, 'approval.resolved', {
      requestId,
      outcome,
      ...(decision.token === undefined ? {} : { tokenExpiresAt: decision.token.expiresAt }),
    })
    this.auditLog.append({
      taskId,
      type: 'approval',
      ...(request.runId === undefined ? {} : { runId: request.runId }),
      payload: { requestId, tier: request.tier, decision: outcome, decidedBy },
    })

    const current = this.requireTask(taskId)
    if (current.state !== 'waiting_approval') return
    if (outcome === 'approved') {
      await this.transition(taskId, 'running')
    } else {
      await this.failTask(
        taskId,
        new FatalError('A human rejected the approval request', { code: 'approval_rejected' }),
      )
    }
  }

  /** Legacy `approvals` rows plus the durable requests, for the existing UI. */
  getApproval(taskId: TaskId, requestId: string): ApprovalRecord | null {
    const durable = this.db.get<DurableApprovalRow>(
      'SELECT * FROM approval_requests WHERE task_id = ? AND id = ?',
      [taskId, requestId],
    )
    if (durable) return this.mapDurableApproval(durable)
    const row = this.db.get<ApprovalRow>('SELECT * FROM approvals WHERE task_id = ? AND request_id = ?', [
      taskId,
      requestId,
    ])
    return row ? this.mapApproval(row) : null
  }

  async listApprovals(taskId: TaskId): Promise<ApprovalRecord[]> {
    this.requireTask(taskId)
    const legacy = this.db
      .all<ApprovalRow>('SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at ASC', [taskId])
      .map((row) => this.mapApproval(row))
    const durable = this.db
      .all<DurableApprovalRow>('SELECT * FROM approval_requests WHERE task_id = ? ORDER BY created_at ASC', [
        taskId,
      ])
      .map((row) => this.mapDurableApproval(row))
    // ES2022 lib has no Array#toSorted; the merged copy is never mutated later.
    // oxlint-disable-next-line unicorn/no-array-sort
    return [...legacy, ...durable].sort((left, right) => left.createdAt - right.createdAt)
  }

  private mapApproval(row: ApprovalRow): ApprovalRecord {
    return {
      id: row.id,
      taskId: row.task_id,
      requestId: row.request_id,
      toolCall: parseJson<ToolCall>(row.tool_call, { name: 'unknown', input: null }),
      reason: row.reason,
      createdAt: row.created_at,
      ...(row.outcome === null ? {} : { outcome: row.outcome as ApprovalOutcome }),
      ...(row.resolved_at === null ? {} : { resolvedAt: row.resolved_at }),
    }
  }

  private mapDurableApproval(row: DurableApprovalRow): ApprovalRecord {
    const outcome =
      row.status === 'approved'
        ? ('approved' as const)
        : row.status === 'rejected' || row.status === 'expired'
          ? ('rejected' as const)
          : undefined
    return {
      id: row.id,
      taskId: row.task_id,
      requestId: row.id,
      toolCall: { name: row.tool, input: parseJson<unknown>(row.args, null) },
      reason: row.reason,
      createdAt: row.created_at,
      ...(outcome === undefined ? {} : { outcome }),
      ...(row.decided_at === null ? {} : { resolvedAt: row.decided_at }),
    }
  }

  /** Durable run identity a scoped token names; survives restarts (HX7). */
  private runIdentity(task: RuntimeTask): string {
    return `${task.id}:${task.attempts}`
  }

  /** The paused or running step for a todo; resume reuses the same row. */
  private findResumableStep(taskId: string, todoId?: string): StepRecord | null {
    const row =
      todoId === undefined
        ? this.db.get<StepRow>(
            "SELECT * FROM steps WHERE task_id = ? AND state IN ('running', 'paused') ORDER BY seq DESC LIMIT 1",
            [taskId],
          )
        : this.db.get<StepRow>(
            "SELECT * FROM steps WHERE task_id = ? AND todo_id = ? AND state IN ('running', 'paused') ORDER BY seq DESC LIMIT 1",
            [taskId, todoId],
          )
    return row ? this.mapStep(row) : null
  }

  /** Scope for a direct `invokeTool` call that has no step row of its own. */
  private callScope(taskId: string, key: string): string {
    return this.findResumableStep(taskId)?.id ?? `call:${key}`
  }

  /**
   * Writes the durable request (idempotent per step/tool/args), bumps the
   * versioned run state and parks the task. No promise is created here.
   */
  private async persistApproval(params: RaiseApprovalParams): Promise<ApprovalRequestRecord> {
    const at = this.now()
    const adopted = await this.adoptPreflight(params)
    const record =
      adopted ??
      (await this.approvalService.request({
        taskId: params.task.id,
        botId: params.botId,
        runId: this.runIdentity(params.task),
        stepId: params.stepId,
        ...(params.todoId === undefined ? {} : { todoId: params.todoId }),
        tool: params.toolCall.name,
        args: this.redactor.redact(params.toolCall.input),
        argsHash: params.argsHash,
        tier: params.tier,
        riskSummary: params.riskSummary,
        proposedOutcome: params.proposedOutcome,
        reason: params.reason,
        mandatory: params.mandatory,
        idempotencyKey: `${params.task.id}:${params.stepId}:${params.toolCall.name}:${params.argsHash}`,
      }))
    if (record.status === 'rejected') {
      throw new FatalError('Approval rejected', { code: 'approval_rejected' })
    }
    if (record.status === 'expired') {
      throw new FatalError('Approval request expired', { code: 'approval_expired' })
    }
    if (record.status === 'approved') {
      throw new FatalError('The approved token is no longer available', {
        code: 'approval_token_unavailable',
      })
    }

    this.approvalService.pause(params.task.id, record.id, params.reason, at)
    if (this.requireTask(params.task.id).state === 'running') {
      await this.transition(params.task.id, 'waiting_approval')
    }
    this.publish(params.task.id, 'approval.request', {
      requestId: record.id,
      toolCall: params.toolCall,
      tool: params.toolCall.name,
      argsHash: params.argsHash,
      tier: params.tier,
      riskSummary: params.riskSummary,
      proposedOutcome: params.proposedOutcome,
      reason: params.reason,
      mandatory: params.mandatory,
      stepId: params.stepId,
      ...(params.todoId === undefined ? {} : { todoId: params.todoId }),
      ...(params.approvalOwner === undefined ? {} : { approvalOwner: params.approvalOwner }),
      expiresAt: record.expiresAt,
      ...(record.bundleId === undefined ? {} : { bundleId: record.bundleId }),
    })
    return record
  }

  /**
   * Ends the call with `NeedsApprovalError` after persisting everything a human
   * and a later runner need (HX1/HX2). Never blocks.
   */
  private async raiseApproval(params: RaiseApprovalParams): Promise<never> {
    const record = await this.persistApproval(params)
    throw new NeedsApprovalError(`Tool call requires approval: ${params.toolCall.name}`, {
      code: 'needs_approval',
      details: {
        approvalId: record.id,
        toolCall: params.toolCall,
        tool: params.toolCall.name,
        argsHash: params.argsHash,
        tier: params.tier,
        riskSummary: params.riskSummary,
        proposedOutcome: params.proposedOutcome,
        reason: params.reason,
        mandatory: params.mandatory,
        stepId: params.stepId,
        ...(params.todoId === undefined ? {} : { todoId: params.todoId }),
        ...(params.approvalOwner === undefined ? {} : { approvalOwner: params.approvalOwner }),
        runId: this.runIdentity(params.task),
        expiresAt: record.expiresAt,
      },
    })
  }

  /** Reads a step's needs-approval error into the durable request row. */
  private async captureApproval(
    taskId: TaskId,
    todo: TodoItem,
    step: StepRecord,
    error: NeedsApprovalError,
  ): Promise<ApprovalRequestRecord> {
    const hint = readApprovalHint(error)
    if (hint.approvalId !== undefined) {
      const existing = await this.approvals.get(hint.approvalId)
      if (existing && existing.taskId === taskId) {
        this.approvalService.pause(taskId, existing.id, hint.reason, this.now())
        if (this.requireTask(taskId).state === 'running') {
          await this.transition(taskId, 'waiting_approval')
        }
        return existing
      }
    }
    const task = this.requireTask(taskId)
    return this.persistApproval({
      task,
      botId: task.botId,
      toolCall: hint.toolCall,
      argsHash: hint.argsHash,
      tier: hint.tier,
      riskSummary: hint.riskSummary,
      proposedOutcome: hint.proposedOutcome,
      reason: hint.reason,
      mandatory: hint.mandatory,
      stepId: step.id,
      todoId: todo.id,
    })
  }

  /** Builds the dependency graph and pauses the branches an open request holds (HX8). */
  private todoGraphFor(taskId: string, todos: readonly TodoItem[]): TodoGraph {
    const graph = new TodoGraph(todos)
    const validation = graph.validate()
    if (!validation.ok) {
      throw new FatalError('Invalid todo graph', { code: 'invalid_todo_graph' })
    }
    const open = this.db.all<{ todo_id: string | null }>(
      `SELECT DISTINCT todo_id FROM approval_requests
        WHERE task_id = ? AND status IN ('pending', 'escalated') AND todo_id IS NOT NULL`,
      [taskId],
    )
    for (const row of open) {
      if (row.todo_id !== null) graph.pause(row.todo_id, 'approval_pending')
    }
    return graph
  }

  /**
   * HX4: an open ask that no step has reached yet is a plan-level pre-flight
   * row, not a parked step, so it never keeps a finished task in
   * `waiting_approval`. A row a step raised — or adopted — always does.
   */
  private hasOpenApproval(taskId: string): boolean {
    const row = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM approval_requests
        WHERE task_id = ? AND status IN ('pending', 'escalated')
          AND (bundle_id IS NULL OR step_id IS NOT NULL)`,
      [taskId],
    )
    return (row?.n ?? 0) > 0
  }

  /** Charges a finished step to the durable ledger (HX12). */
  private async chargeBudget(taskId: string, usage: StepOutcome['usage']): Promise<void> {
    try {
      await this.budget.consume(taskId, {
        ...(usage?.tokens === undefined ? {} : { tokens: usage.tokens }),
        ...(usage?.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
        toolCalls: usage?.toolCalls ?? 1,
      })
    } catch (error) {
      // A ledger fault must not turn a successful step into a failure.
      this.publish(taskId, 'diagnostic', {
        reason: 'budget.consume_failed',
        message: this.redactor.redactText(error instanceof Error ? error.message : String(error)),
      })
    }
  }

  /** Hands the workspace to a human: the bot stops before spending again (HX12). */
  beginTakeOver(taskId: TaskId, by: string, ttlMs = 300_000): TakeOverDecision {
    const decision = this.takeOver.acquire(taskId, by, this.now(), ttlMs)
    if (decision.granted) {
      this.budget.stop(taskId, `takeover:${by}`)
      this.activeRuns.get(taskId)?.controller.abort('takeover')
    }
    return decision
  }

  endTakeOver(taskId: TaskId, by: string): boolean {
    return this.takeOver.release(taskId, by)
  }

  takeOverHolder(taskId: TaskId): TakeOverLeaseRecord | null {
    return this.takeOver.current(taskId, this.now())
  }

  /**
   * Per-bot autonomy, read on every gate evaluation (F2). The row lives in
   * `settings` so a restart keeps it and no process state is needed.
   */
  getAutonomy(botId: BotId): AutonomyLevel {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      `${AUTONOMY_SETTING_PREFIX}${botId}`,
    ])
    if (row === undefined || row === null) return this.autonomy
    const stored = parseJson<unknown>(row.value, null)
    return isAutonomyLevel(stored) ? stored : this.autonomy
  }

  setAutonomy(botId: BotId, autonomy: AutonomyLevel): AutonomyLevel {
    if (!isAutonomyLevel(autonomy)) {
      throw new FatalError(`Unknown autonomy level: ${String(autonomy)}`, {
        code: 'invalid_autonomy',
      })
    }
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [`${AUTONOMY_SETTING_PREFIX}${botId}`, JSON.stringify(autonomy), this.now()],
    )
    return autonomy
  }

  /** Standing approvals are durable rows the policy gate may consume (HX15). */
  listStandingApprovals(botId: BotId): StandingApprovalRef[] {
    const rows = this.db.all<{
      id: string
      tool: string
      args_hash: string
      tier: string
      expires_at: number
      uses: number
      max_uses: number
    }>(
      `SELECT id, tool, args_hash, tier, expires_at, uses, max_uses
         FROM standing_approvals
        WHERE bot_id = ? AND revoked_at IS NULL AND uses < max_uses AND expires_at > ?
        ORDER BY created_at ASC`,
      [botId, this.now()],
    )
    return rows.map((row) => ({
      id: row.id,
      tool: row.tool,
      argsHash: row.args_hash,
      tier: row.tier as RiskTier,
      expiresAt: row.expires_at,
      uses: row.uses,
      maxUses: row.max_uses,
    }))
  }

  /** One use is spent only when the policy actually relied on it. */
  private consumeStandingApproval(botId: BotId, tool: string, argsHash: string): void {
    this.db.run(
      `UPDATE standing_approvals SET uses = uses + 1
        WHERE bot_id = ? AND tool = ? AND args_hash = ? AND revoked_at IS NULL AND uses < max_uses`,
      [botId, tool, argsHash],
    )
  }

  revokeStandingApproval(id: string): boolean {
    const before = this.db.get<{ id: string }>(
      'SELECT id FROM standing_approvals WHERE id = ? AND revoked_at IS NULL',
      [id],
    )
    if (!before) return false
    this.db.run('UPDATE standing_approvals SET revoked_at = ? WHERE id = ?', [this.now(), id])
    return true
  }

  /** The durable "why was this allowed" trail (HX10). */
  private recordPolicyDecision(
    task: RuntimeTask,
    tool: string,
    argsHash: string,
    verdict: PolicyVerdict,
  ): void {
    const reason =
      verdict.decision === 'ask' ? verdict.request.reason : verdict.reason
    this.db.run(
      `INSERT INTO policy_decisions
         (id, task_id, bot_id, tool, args_hash, tier, decision, reason, auto_approved, approval_id, outcome, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      [
        newId('policy'),
        task.id,
        task.botId,
        tool,
        argsHash,
        verdict.tier,
        verdict.decision,
        this.redactor.redactText(reason),
        verdict.decision === 'allow' && verdict.autoApproved ? 1 : 0,
        this.now(),
      ],
    )
  }

  listPolicyDecisions(taskId: TaskId): Array<Record<string, unknown>> {
    return this.db.all<Record<string, unknown>>(
      'SELECT * FROM policy_decisions WHERE task_id = ? ORDER BY at ASC, rowid ASC',
      [taskId],
    )
  }

  /** Clears a pause whose approval is already settled, once work resumes. */
  private async clearSettledPause(taskId: string): Promise<void> {    const state = this.approvalService.getRunState(taskId)
    if (state?.pendingApprovalId === undefined) return
    const approval = await this.approvals.get(state.pendingApprovalId)
    if (approval && (approval.status === 'pending' || approval.status === 'escalated')) return
    this.approvalService.resume(taskId)
  }

  /**
   * Durable sweep (HX4): expire, remind, escalate. Expiry fails closed; nothing
   * here ever approves a request.
   */
  async sweepApprovals(now = this.now()): Promise<{
    expired: readonly ApprovalRequestRecord[]
    reminders: readonly ApprovalRequestRecord[]
    escalations: readonly ApprovalRequestRecord[]
  }> {
    const result = await this.approvalService.sweep(now)
    for (const request of result.reminders) {
      this.publish(request.taskId, 'approval.reminder', {
        requestId: request.id,
        escalationLevel: request.escalationLevel,
        expiresAt: request.expiresAt,
      })
    }
    for (const request of result.escalations) {
      this.publish(request.taskId, 'approval.escalated', {
        requestId: request.id,
        escalationLevel: request.escalationLevel,
        reason: request.reason,
      })
    }
    for (const request of result.expired) {
      this.publish(request.taskId, 'approval.expired', {
        requestId: request.id,
        expiresAt: request.expiresAt,
      })
      const task = await this.getTask(request.taskId)
      if (!task || task.state !== 'waiting_approval') continue
      const state = this.approvalService.getRunState(task.id)
      if (state?.pendingApprovalId !== undefined && state.pendingApprovalId !== request.id) continue
      await this.failTask(
        task.id,
        new FatalError('Approval request expired', { code: 'approval_expired' }),
      )
    }
    return result
  }

  /**
   * Settles everything a task's move makes moot (S10 D2): open durable rows,
   * and `approval.request` events that never had a durable row because the
   * in-core gate held the ask in memory and lost it with the process. Each
   * settlement is published so every open window drops the card instead of
   * keeping "Approval needed" forever.
   */
  private async expireStaleApprovals(
    taskId: string,
    reason: string,
    options: { readonly keepBundles?: boolean; readonly onlyEvents?: boolean } = {},
  ): Promise<void> {
    const at = this.now()
    const expired: ApprovalRequestRecord[] =
      options.onlyEvents === true
        ? []
        : [...(await this.approvals.expireOpenForTask(taskId, at, options))]
    for (const request of expired) {
      this.publish(taskId, 'approval.expired', {
        requestId: request.id,
        expiresAt: request.expiresAt,
        reason,
      })
    }
    this.expireUnbackedApprovalEvents(
      taskId,
      reason,
      new Set(expired.map((request) => request.id)),
    )
  }

  /**
   * Expires `approval.request` events with no durable row behind them. A row
   * that exists owns the truth (it may still be a live bundle ask); an event
   * that already has a resolution is left alone. Safe to run repeatedly.
   */
  private expireUnbackedApprovalEvents(
    taskId: string,
    reason: string,
    handled: ReadonlySet<string>,
  ): void {
    const rows = this.db.all<{ type: string; payload: string }>(
      `SELECT type, payload FROM events
        WHERE task_id = ? AND type IN ('approval.request', 'approval.resolved', 'approval.expired')
        ORDER BY seq ASC`,
      [taskId],
    )
    const settled = new Set<string>(handled)
    const requests = new Map<string, unknown>()
    for (const row of rows) {
      let payload: unknown
      try {
        payload = JSON.parse(row.payload) as unknown
      } catch {
        continue
      }
      const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null
      const requestId = typeof record?.requestId === 'string' ? record.requestId : null
      if (requestId === null) continue
      if (row.type === 'approval.request') requests.set(requestId, record)
      else settled.add(requestId)
    }
    for (const [requestId, payload] of requests) {
      if (settled.has(requestId)) continue
      if (this.approvalRowExists(requestId)) continue
      const expiresAt = (payload as { expiresAt?: unknown }).expiresAt
      this.publish(taskId, 'approval.expired', {
        requestId,
        ...(typeof expiresAt === 'number' ? { expiresAt } : {}),
        reason,
      })
    }
  }

  private approvalRowExists(requestId: string): boolean {
    const row = this.db.get<{ status: string }>('SELECT status FROM approval_requests WHERE id = ?', [
      requestId,
    ])
    return row !== undefined && row !== null
  }

  /** True when the id was raised as an `approval.request` event for this task. */
  private approvalEventExists(taskId: string, requestId: string): boolean {
    const rows = this.db.all<{ payload: string }>(
      "SELECT payload FROM events WHERE task_id = ? AND type = 'approval.request'",
      [taskId],
    )
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload) as { requestId?: unknown }
        if (payload.requestId === requestId) return true
      } catch {
        // A malformed row cannot name this request.
      }
    }
    return false
  }

  // ---------------------------------------------------------------- cancellation

  async cancel(taskId: TaskId): Promise<RuntimeTask> {
    const task = this.requireTask(taskId)
    if (isTerminal(task.state)) return task
    const updated = this.tx(() => {
      this.db.run(
        "UPDATE steps SET state = 'cancelled', ended_at = ? WHERE task_id = ? AND state IN ('running', 'paused')",
        [this.now(), taskId],
      )
      return this.transitionUnsafe(taskId, 'cancelled')
    })

    this.approvalService.abandon(taskId)
    await this.expireStaleApprovals(taskId, 'task_cancelled')
    this.budget.stop(taskId, 'cancelled')
    this.activeRuns.get(taskId)?.controller.abort('cancelled')
    const runId = this.activeRunIds.get(taskId)
    if (runId && this.harness) await this.harness.stop(runId).catch(() => undefined)
    return updated
  }

  /** Cooperative pause; the task can resume from its last checkpoint. */
  async pause(taskId: TaskId): Promise<RuntimeTask> {
    const task = this.requireTask(taskId)
    if (task.state !== 'running') return task
    this.activeRuns.get(taskId)?.controller.abort('paused')
    const updated = await this.transition(taskId, 'paused')
    this.approvalService.abandon(taskId)
    const runId = this.activeRunIds.get(taskId)
    if (runId && this.harness) await this.harness.stop(runId).catch(() => undefined)
    return updated
  }

  // ------------------------------------------------------- side effects (R8)

  async runSideEffect<T>(taskId: TaskId, key: string, fn: () => Promise<T>): Promise<T> {
    this.requireTask(taskId)
    const fullKey = `sideeffect:${taskId}:${key}`
    const existing = this.readLedger(fullKey)
    if (existing?.status === 'done') return existing.result as T

    this.writeLedger(fullKey, { status: 'pending', at: this.now() })
    try {
      const result = await fn()
      this.writeLedger(fullKey, { status: 'done', result, at: this.now() })
      return result
    } catch (error) {
      this.deleteLedger(fullKey)
      throw error
    }
  }

  private readLedger(fullKey: string): LedgerEntry | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [fullKey])
    return row ? parseJson<LedgerEntry | null>(row.value, null) : null
  }

  private writeLedger(fullKey: string, entry: LedgerEntry): void {
    this.tx(() => {
      this.db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [fullKey, JSON.stringify(this.redactor.redact(entry)), this.now()],
      )
    })
  }

  private deleteLedger(fullKey: string): void {
    this.tx(() => {
      this.db.run('DELETE FROM settings WHERE key = ?', [fullKey])
    })
  }

  /**
   * Permission-gated, idempotent tool call (R8/R9) that never waits for a human
   * (HX1). A scoped token minted by an earlier decision is claimed and consumed
   * first; otherwise policy decides, and an Ask ends with `NeedsApprovalError`.
   */
  async invokeTool(
    taskId: TaskId,
    call: ToolCall,
    options: { idempotencyKey?: string; runId?: string; stepId?: string; todoId?: string } = {},
  ): Promise<ToolCallResult> {
    const task = this.requireTask(taskId)
    const bot = this.requireBot(task.botId)
    const key =
      options.idempotencyKey ?? `tool:${call.name}:${stableHash(stableStringify(call.input))}`
    const fullKey = `sideeffect:${taskId}:${key}`
    const cached = this.readLedger(fullKey)
    if (cached?.status === 'done') {
      this.publish(taskId, 'tool.result', { call: call.name, cached: true })
      return cached.result as ToolCallResult
    }

    const argsHash = hashToolArgs(call.input)
    const resumable = this.findResumableStep(taskId)
    const stepId = options.stepId ?? resumable?.id ?? `call:${key}`
    const todoId = options.todoId ?? resumable?.todoId
    const runId = options.runId ?? this.activeRunIds.get(taskId)

    // An approval decided earlier is a signed, single-use capability (HX7).
    // It is claimed before policy so a resumed step needs no second human.
    const stored = this.approvals.findUnconsumed(taskId, stepId, call.name, argsHash)
    if (stored !== null) {
      const expected: ExpectedTokenScope = {
        runId: this.runIdentity(task),
        stepId,
        tool: call.name,
        argsHash,
      }
      const claim = await this.approvals.consumeToken(
        stored.requestId,
        expected,
        this.approvalKey,
        this.now(),
      )
      if (!claim.ok) {
        this.publish(taskId, 'approval.token_rejected', {
          requestId: stored.requestId,
          reason: claim.reason,
          tool: call.name,
        })
        this.publish(taskId, 'tool.result', { call: call.name, denied: true })
        throw new FatalError(`Approval token rejected (${claim.reason})`, {
          code: `approval_token_${claim.reason}`,
        })
      }
      this.publish(taskId, 'approval.consumed', {
        requestId: stored.requestId,
        tool: call.name,
        stepId,
      })
    } else {
      await this.gateToolCall(task, bot, call, {
        argsHash,
        stepId,
        ...(todoId === undefined ? {} : { todoId }),
      })
    }

    if (!this.harness) {
      throw new FatalError('No harness is configured', { code: 'harness_unavailable' })
    }
    if (!runId) {
      throw new FatalError('No active harness run for this task', { code: 'no_active_run' })
    }

    this.writeLedger(fullKey, { status: 'pending', at: this.now() })
    const startedAt = this.now()
    try {
      const result = await this.harness.callTool({ runId, call, idempotencyKey: key })
      this.writeLedger(fullKey, { status: 'done', result, at: this.now() })
      this.publish(taskId, 'tool.result', { call: call.name, ok: result.ok, cached: false })
      this.auditLog.append({
        taskId,
        type: 'tool_call',
        ...(runId === undefined ? {} : { runId }),
        payload: {
          tool: call.name,
          args: this.redactor.redact(call.input),
          result: this.redactor.redact(result),
          durationMs: this.now() - startedAt,
          ok: result.ok,
        },
      })
      return result
    } catch (error) {
      this.deleteLedger(fullKey)
      this.auditLog.append({
        taskId,
        type: 'tool_call',
        ...(runId === undefined ? {} : { runId }),
        payload: {
          tool: call.name,
          args: this.redactor.redact(call.input),
          result: this.redactor.redactText(error instanceof Error ? error.message : String(error)),
          durationMs: this.now() - startedAt,
          ok: false,
        },
      })
      throw error
    }
  }

  /**
   * Policy (HX2) or the legacy permission port decides. `block`/`deny` throw;
   * `ask` persists the durable request and throws `NeedsApprovalError`.
   */
  private async gateToolCall(
    task: RuntimeTask,
    bot: Bot,
    call: ToolCall,
    scope: { argsHash: string; stepId: string; todoId?: string },
  ): Promise<void> {
    const base = {
      task,
      botId: bot.id,
      toolCall: call,
      argsHash: scope.argsHash,
      stepId: scope.stepId,
      ...(scope.todoId === undefined ? {} : { todoId: scope.todoId }),
    }

    // HX13: a delegated child may only use the tools its parent granted, and
    // never holds more risk than the parent allowed. Checked before any policy
    // so an over-broad child call is refused, not turned into an approval.
    const delegation = this.delegation?.policyFor(task.id)
    if (delegation !== undefined && !delegation.allowedTools.has(call.name)) {
      this.publish(task.id, 'delegation.denied', {
        tool: call.name,
        reason: 'tool_not_delegated',
        allowedTools: [...delegation.allowedTools],
      })
      this.publish(task.id, 'tool.result', { call: call.name, denied: true })
      throw new FatalError(`Tool call is outside the delegated allow-list: ${call.name}`, {
        code: 'delegation_tool_denied',
      })
    }
    const approvalOwner =
      delegation?.approvalOwner === undefined ? {} : { approvalOwner: delegation.approvalOwner }

    if (this.policy) {
      const standing = this.listStandingApprovals(bot.id)
      const verdict = await this.policy.evaluate(call, {
        botId: bot.id,
        taskId: task.id,
        workspaceDir: task.workspaceDir,
        permissionLevel: task.permissionLevel,
        autonomy: this.getAutonomy(task.botId),
        ...(standing.length === 0 ? {} : { standingApprovals: standing }),
      })
      this.recordPolicyDecision(task, call.name, scope.argsHash, verdict)
      if (
        delegation !== undefined &&
        riskRank(verdict.tier) > riskRank(delegation.maxRiskTier)
      ) {
        this.publish(task.id, 'delegation.denied', {
          tool: call.name,
          reason: 'tier_not_delegated',
          tier: verdict.tier,
          maxRiskTier: delegation.maxRiskTier,
        })
        this.publish(task.id, 'tool.result', { call: call.name, blocked: true })
        throw new FatalError(
          `Tool call needs ${verdict.tier} but the delegation allows at most ${delegation.maxRiskTier}`,
          { code: 'delegation_tier_denied' },
        )
      }
      this.publish(task.id, 'policy.decision', {
        tool: call.name,
        argsHash: scope.argsHash,
        tier: verdict.tier,
        decision: verdict.decision,
        ...(verdict.decision === 'allow'
          ? { reason: verdict.reason, autoApproved: verdict.autoApproved }
          : {}),
        ...(verdict.decision === 'block' ? { reason: verdict.reason, code: verdict.code } : {}),
      })
      if (verdict.decision === 'block') {
        this.publish(task.id, 'tool.result', { call: call.name, blocked: true })
        throw new FatalError(`Tool call blocked by policy: ${call.name}`, { code: verdict.code })
      }
      if (verdict.decision === 'ask') {
        return this.raiseApproval({
          ...base,
          tier: verdict.request.tier,
          riskSummary: verdict.request.riskSummary,
          proposedOutcome: verdict.request.proposedOutcome,
          reason: verdict.request.reason,
          mandatory: verdict.request.mandatory,
          ...approvalOwner,
        })
      }
      if (verdict.autoApproved) this.consumeStandingApproval(bot.id, call.name, scope.argsHash)
      return
    }

    if (!this.permission) {
      throw new FatalError('No permission engine is configured', { code: 'permission_unavailable' })
    }
    const context: PermissionContext = {
      botId: bot.id,
      taskId: task.id,
      workspaceDir: task.workspaceDir,
      level: task.permissionLevel,
    }
    const decision = await this.permission.check(context, call)
    this.publish(task.id, 'tool.call', { call, decision })
    if (decision === 'deny') {
      this.publish(task.id, 'tool.result', { call: call.name, denied: true })
      throw new FatalError(`Tool call denied: ${call.name}`, { code: 'tool_denied' })
    }
    if (decision === 'ask') {
      return this.raiseApproval({
        ...base,
        tier: 'tier2',
        riskSummary: `Tool call requires approval: ${call.name}`,
        proposedOutcome: `Run ${call.name} with the given arguments`,
        reason: `Tool call requires approval: ${call.name}`,
        mandatory: false,
        ...approvalOwner,
      })
    }
  }

  // ---------------------------------------------------------------- execution

  runTask(taskId: TaskId): Promise<RunResult> {
    const existing = this.activeRuns.get(taskId)
    if (existing) return existing.promise

    const controller = new AbortController()
    const promise = this.executeTask(taskId, controller).finally(() => {
      this.activeRuns.delete(taskId)
    })
    this.activeRuns.set(taskId, { controller, promise })
    return promise
  }

  /** Works every runnable task, a few at a time; multiple bots run side by side. */
  async runAll(filter: TaskFilter = {}): Promise<RunResult[]> {
    const tasks = (await this.listTasks(filter)).filter(
      (task) => !isTerminal(task.state) && task.state !== 'waiting_approval',
    )
    const queue = [...tasks]
    const results: RunResult[] = []
    const workers = Array.from({ length: Math.min(this.maxConcurrency, queue.length) }, async () => {
      for (;;) {
        const next = queue.shift()
        if (!next) return
        results.push(await this.runTask(next.id))
      }
    })
    await Promise.all(workers)
    // ES2022 lib (tsconfig.base) has no Array#toSorted.
    // oxlint-disable-next-line unicorn/no-array-sort
    return results.sort((left, right) => left.taskId.localeCompare(right.taskId))
  }

  private async executeTask(taskId: TaskId, controller: AbortController): Promise<RunResult> {
    let task = this.requireTask(taskId)
    if (isTerminal(task.state)) return this.resultOf(task)
    if (this.closed) throw new FatalError('Runtime is closed', { code: 'runtime_closed' })

    if (task.state === 'waiting_approval') {
      const plan = await this.approvalService.resumePlan(taskId)
      if (plan.kind === 'pending') {
        return this.resultOf(task, 'waiting_approval')
      }
      if (plan.kind === 'rejected') {
        const failed = await this.failTask(
          taskId,
          new FatalError('A human rejected the approval request', { code: 'approval_rejected' }),
        )
        return this.resultOf(failed, 'failed')
      }
      if (plan.kind === 'expired') {
        const failed = await this.failTask(
          taskId,
          new FatalError('Approval request expired', { code: 'approval_expired' }),
        )
        return this.resultOf(failed, 'failed')
      }
      // Approved: a fresh run continues the paused todo and claims the token.
      // `none` is an ask the in-core gate held in memory: a crash lost the
      // promise but not the pause, so the step runs again and asks again.
      task = await this.transition(taskId, 'running')
    }

    if (task.state === 'failed' && task.attempts >= task.maxAttempts) {
      this.publish(taskId, 'diagnostic', { reason: 'attempts_exhausted', attempts: task.attempts })
      return this.resultOf(task, 'failed')
    }

    // A human holding the workspace takes precedence over the bot (HX12).
    if (this.takeOver.current(taskId, this.now()) !== null) {
      const parked = canTransition(task.state, 'paused') ? await this.transition(taskId, 'paused') : task
      return this.resultOf(parked, 'paused')
    }

    if (!this.acquireLease(taskId)) return this.resultOf(task, 'leased_elsewhere')
    this.publish(taskId, 'diagnostic', { reason: 'lease.acquired', owner: this.ownerId })

    let runId: string | undefined
    const heartbeat = setInterval(() => {
      if (!this.renewLease(taskId)) {
        this.leaseLost.add(taskId)
        controller.abort('lease_lost')
      }
    }, this.heartbeatIntervalMs)
    this.heartbeats.add(heartbeat)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()

    try {
      task = this.requireTask(taskId)
      if (task.state !== 'running') task = await this.transition(taskId, 'running')
      await this.clearSettledPause(taskId)

      // HX4: one dry run over the plan, one durable bundle of asks, before the
      // first step. The bundle is a read of the plan: the task keeps running and
      // each step adopts its own row when it reaches its ask.
      await this.preflightPlan(taskId)

      // HX6: every step of this task runs in the bot's sandbox workspace.
      const workspaceDir = await this.sandboxWorkspaceFor(task)

      const deadline =
        task.taskTimeoutMs !== undefined && task.taskTimeoutMs > 0
          ? task.createdAt + task.taskTimeoutMs
          : undefined

      // One durable ledger row per task, so a restart keeps the spend (HX12).
      // Never overwrite limits a caller already configured on this ledger.
      const limits = task.budgetLimits ?? this.budgetDefaults
      if (limits !== undefined) {
        await this.budget.configure(taskId, limits, task.createdAt, taskId)
      }

      for (;;) {
        task = this.requireTask(taskId)
        if (task.state === 'cancelled') return this.resultOf(task, 'cancelled')
        if (this.leaseLost.has(taskId)) return this.resultOf(task, 'lease_lost')
        if (controller.signal.aborted) {
          return this.resultOf(task, task.state === 'paused' ? 'paused' : undefined)
        }
        if (!this.renewLease(taskId)) {
          this.leaseLost.add(taskId)
          controller.abort('lease_lost')
          return this.resultOf(task, 'lease_lost')
        }
        if (deadline !== undefined && this.now() >= deadline) {
          const failed = await this.failTask(
            taskId,
            new FatalError('Task timed out', { code: 'task_timeout' }),
          )
          return this.resultOf(failed, 'failed')
        }

        // Limits are checked before the step spends again, so a runaway loop
        // stops instead of growing the bill (HX12).
        if (this.budget.isStopped(taskId)) {
          const reason = this.budget.stopReason(taskId) ?? 'stopped'
          const failed = await this.failTask(
            taskId,
            new FatalError(`Run stopped: ${reason}`, { code: 'run_stopped' }),
          )
          return this.resultOf(failed, 'failed')
        }
        const verdict = await this.budget.check(taskId)
        if (verdict.decision === 'exceeded') {
          this.publish(taskId, 'budget.exceeded', {
            limit: verdict.limit,
            used: verdict.used,
            limitValue: verdict.limitValue,
          })
          const failed = await this.failTask(
            taskId,
            new FatalError(`Budget exceeded: ${verdict.limit}`, { code: 'budget_exceeded' }),
          )
          return this.resultOf(failed, 'failed')
        }

        const graph = this.todoGraphFor(taskId, task.todos)
        const open = graph.ready(this.now())[0]
        if (!open) {
          if (this.hasOpenApproval(taskId)) return this.resultOf(task, 'waiting_approval')
          if (graph.blocked().length > 0) {
            const parked = canTransition(task.state, 'paused')
              ? await this.transition(taskId, 'paused')
              : task
            return this.resultOf(parked, 'paused')
          }
          task = await this.transition(taskId, 'done')
          this.captureSuccessfulRun(task)
          return this.resultOf(task, 'done')
        }

        const stepResult = await this.executeStep(
          task,
          open,
          controller.signal,
          deadline,
          (id) => {
            runId = id
            this.activeRunIds.set(taskId, id)
          },
          workspaceDir,
        )
        if (stepResult === 'paused') {
          const parked = this.requireTask(taskId)
          if (parked.state !== 'waiting_approval') return this.resultOf(parked, undefined)
          // HX8: a step waiting for a human must not freeze independent work.
          const rest = this.todoGraphFor(taskId, parked.todos)
          if (rest.ready(this.now()).length > 0) {
            task = await this.transition(taskId, 'running')
            continue
          }
          return this.resultOf(parked, 'waiting_approval')
        }
      }
    } catch (error) {
      const current = this.requireTask(taskId)
      if (current.state === 'cancelled') return this.resultOf(current, 'cancelled')
      if (this.leaseLost.has(taskId)) return this.resultOf(current, 'lease_lost')
      const failed = await this.failTask(taskId, error)
      return this.resultOf(failed, 'failed')
    } finally {
      clearInterval(heartbeat)
      this.heartbeats.delete(heartbeat)
      this.leaseLost.delete(taskId)
      this.activeRunIds.delete(taskId)
      this.releaseLease(taskId)
      if (runId && this.harness) await this.harness.stop(runId).catch(() => undefined)
    }
  }

  private async executeStep(
    task: RuntimeTask,
    todo: TodoItem,
    signal: AbortSignal,
    deadline: number | undefined,
    onRunId: (runId: string) => void,
    workspaceDir?: string,
  ): Promise<'done' | 'paused'> {
    const existing = this.findResumableStep(task.id, todo.id)
    let step: StepRecord
    if (existing) {
      step = existing
      // A paused row is reused, not recreated: the approval is scoped to it.
      if (step.state === 'paused') this.setStepState(step.id, 'running')
      this.publish(task.id, 'step.start', {
        stepId: step.id,
        todoId: todo.id,
        label: step.label,
        attempt: step.attempts,
        resumed: true,
      })
    } else {
      step = this.createStep(task.id, todo)
      this.publish(task.id, 'step.start', {
        stepId: step.id,
        todoId: todo.id,
        label: todo.title,
        attempt: 0,
        resumed: false,
      })
    }

    if (todo.status === 'pending') {
      const current = this.requireTask(task.id)
      const todos = current.todos.map((item) =>
        item.id === todo.id ? { ...item, status: 'in_progress' as const } : item,
      )
      this.tx(() => this.saveTodosUnsafe(task.id, todos))
    }

    const fresh = this.requireTask(task.id)
    const last = fresh.lastCheckpointId ? this.getCheckpoint(fresh.lastCheckpointId) : null
    const lastState =
      last?.state !== null && typeof last?.state === 'object'
        ? (last.state as { phase?: unknown; todoId?: unknown })
        : undefined
    const hasPreStepCheckpoint =
      last !== null && last.stepId === step.id && lastState?.phase === 'before' && lastState.todoId === todo.id
    if (!hasPreStepCheckpoint) {
      await this.checkpoint(
        task.id,
        {
          stepId: step.id,
          label: `before ${todo.title}`,
          state: { phase: 'before', todoId: todo.id, todos: this.requireTask(task.id).todos },
        },
        { snapshotWorkspace: true },
      )
    }

    let attempt = step.attempts
    let invalidResponses = 0
    for (;;) {
      if (signal.aborted) {
        this.finishStep(step.id, 'cancelled')
        return 'done'
      }
      const current = this.requireTask(task.id)
      if (current.state === 'cancelled') {
        this.finishStep(step.id, 'cancelled')
        return 'done'
      }
      const remaining = deadline === undefined ? undefined : deadline - this.now()
      if (remaining !== undefined && remaining <= 0) {
        throw new FatalError('Task timed out', { code: 'task_timeout' })
      }

      attempt += 1
      this.db.run('UPDATE steps SET attempts = ? WHERE id = ?', [attempt, step.id])
      this.publish(task.id, 'diagnostic', {
        reason: 'step.attempt',
        stepId: step.id,
        todoId: todo.id,
        attempt,
      })

      const attemptController = new AbortController()
      const onOuterAbort = (): void => attemptController.abort(signal.reason)
      if (signal.aborted) attemptController.abort(signal.reason)
      else signal.addEventListener('abort', onOuterAbort, { once: true })

      const configuredTimeout = current.stepTimeoutMs ?? this.defaultStepTimeoutMs
      let timeoutMs = configuredTimeout > 0 ? configuredTimeout : 0
      let timeoutIsTask = false
      if (remaining !== undefined && (timeoutMs === 0 || remaining < timeoutMs)) {
        timeoutMs = remaining
        timeoutIsTask = true
      }

      try {
        const context = await this.buildStepContext(current, todo, step, attempt, (id) => {
          this.activeRunIds.set(task.id, id)
          onRunId(id)
        }, workspaceDir)
        const stepPromise = this.stepRunner.run(context, attemptController.signal)
        const outcome = await this.withTimeout(stepPromise, timeoutMs, attemptController, timeoutIsTask)

        if (signal.aborted) {
          this.finishStep(step.id, 'cancelled')
          return 'done'
        }
        const after = this.requireTask(task.id)
        if (after.state === 'cancelled') {
          this.finishStep(step.id, 'cancelled')
          return 'done'
        }
        const todos = this.applyStepOutcome(after.todos, todo, outcome.todos)
        this.tx(() => this.saveTodosUnsafe(task.id, todos))
        await this.chargeBudget(task.id, outcome.usage)
        this.finishStep(step.id, 'done')
        this.publish(task.id, 'step.end', {
          stepId: step.id,
          todoId: todo.id,
          attempt,
          result: outcome.result,
        })
        await this.checkpoint(
          task.id,
          {
            stepId: step.id,
            label: `after ${todo.title}`,
            state: { phase: 'after', todoId: todo.id, todos: this.requireTask(task.id).todos },
          },
          { snapshotWorkspace: true },
        )
        return 'done'
      } catch (error) {
        if (signal.aborted) {
          this.finishStep(step.id, 'cancelled')
          return 'done'
        }
        const after = this.requireTask(task.id)
        if (after.state === 'cancelled') {
          this.finishStep(step.id, 'cancelled')
          return 'done'
        }

        let h1 = asH1BotError(error)
        if (h1.kind === 'retryable' && attempt >= current.maxStepAttempts &&
          h1.code.startsWith('model_endpoint_') && h1.code !== 'model_endpoint_invalid_response') {
          h1 = new RetryableError(`${h1.message} (retry budget exhausted after ${attempt} attempts)`, {
            code: h1.code, details: h1.details,
          })
        }
        const info = toTaskError(h1)
        this.publish(task.id, 'error', {
          stepId: step.id,
          todoId: todo.id,
          attempt,
          kind: info.kind,
          code: info.code,
          message: this.redactor.redactText(info.message),
        })

        if (h1.kind === 'needs_approval') {
          // HX1: persist the wait, park the step and end the run. Nothing stays
          // in memory: a restart reads the request back from SQLite.
          await this.captureApproval(task.id, todo, step, h1)
          if (signal.aborted) {
            this.finishStep(step.id, 'cancelled')
            return 'done'
          }
          this.finishStep(step.id, 'paused', info)
          return 'paused'
        }

        this.finishStep(step.id, 'failed', info)

        if (h1.code === 'model_endpoint_invalid_response') invalidResponses += 1
        if (h1.kind === 'retryable' && attempt < current.maxStepAttempts && invalidResponses < 2) {
          const details = h1.details as { retryAfterMs?: unknown } | undefined
          const delay = this.backoff(attempt, details?.retryAfterMs)
          this.publish(task.id, 'retry.scheduled', {
            stepId: step.id,
            attempt,
            nextAttempt: attempt + 1,
            code: h1.code,
            delayMs: delay,
          })
          await sleep(delay, signal)
          if (signal.aborted) {
            this.finishStep(step.id, 'cancelled')
            return 'done'
          }
          this.setStepState(step.id, 'running')
          continue
        }

        if (h1.kind === 'retryable') {
          this.publish(task.id, 'diagnostic', { reason: 'retry.exhausted', stepId: step.id, attempt, code: h1.code })
        }
        throw h1
      } finally {
        signal.removeEventListener('abort', onOuterAbort)
      }
    }
  }

  /**
   * HX9: one durable-progress turn. Reads the artifact for this run, folds the
   * task's current todo list into it, writes the next version and prepends the
   * digest to the instructions. A stale (newer) write wins, so a second runtime
   * cannot overwrite progress it did not see.
   */
  private async progressForTurn(
    task: RuntimeTask,
    baseInstructions: string,
  ): Promise<{ artifact: ProgressArtifact; instructions: string }> {
    // Keyed by task, not by `runIdentity`: the plan must survive a retry, and
    // `runIdentity` changes with the attempt count.
    const runId = task.id as unknown as RunId
    const previous = await this.progressStore.read(runId)
    const doneTodos = task.todos.filter((item) => item.status === 'done').map((item) => item.title)
    const openNow = task.todos.filter((item) => item.status !== 'done').map((item) => item.title)
    const openTodos = mergeTitles(previous?.openTodos ?? [], openNow).filter(
      (title) => !doneTodos.includes(title),
    )
    const artifact: ProgressArtifact = {
      runId,
      taskId: task.id as TaskId,
      plan: mergeTitles(previous?.plan ?? [], task.todos.map((item) => item.title)),
      openTodos,
      doneTodos: mergeTitles(previous?.doneTodos ?? [], doneTodos),
      summary: previous?.summary ?? task.goal,
      updatedAt: this.now(),
      version: (previous?.version ?? 0) + 1,
    }
    const outcome = await this.progressStore.write(artifact)
    const stored = outcome.ok ? artifact : (outcome.stored ?? artifact)
    const assembled = [progressDigest(stored), baseInstructions]
      .filter((part) => part.trim() !== '')
      .join('\n\n')
    const guarded = guardProgress(stored, assembled)
    if (!guarded.ok) {
      this.publish(task.id, 'progress.compaction_rejected', { missing: guarded.missing })
    }
    return { artifact: stored, instructions: guarded.compacted }
  }

  /**
   * HX4: read the whole plan once, before the first step, and store every Ask
   * as one durable bundle. A task with no policy, no plan or an already-run
   * pre-flight does nothing; a policy failure is reported, never fatal.
   */
  private async preflightPlan(taskId: TaskId): Promise<void> {
    const policy = this.policy
    if (policy === undefined) return
    const task = this.requireTask(taskId)
    if (task.todos.length === 0) return
    const marker = `preflight:${task.id}`
    const done = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [marker])
    // Bun's `.get()` returns null for a missing row, not undefined.
    if (done !== undefined && done !== null) return

    const plan = task.todos.map((todo) => ({
      id: todo.id,
      title: todo.title,
      ...(todo.tools === undefined ? {} : { tools: todo.tools }),
    }))
    let asks: readonly AskRequest[]
    try {
      asks = await policy.dryRun(plan, {
        botId: task.botId,
        taskId: task.id,
        workspaceDir: task.workspaceDir,
        permissionLevel: task.permissionLevel,
        autonomy: this.getAutonomy(task.botId),
      })
    } catch (error) {
      this.publish(task.id, 'diagnostic', {
        reason: 'preflight.failed',
        message: error instanceof Error ? error.message : 'unknown',
      })
      return
    }

    // Mark before writing the bundle: a crash mid-write must not re-ask on the
    // next start, and a bundle request is idempotent on its own keys.
    this.tx(() => {
      this.db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [marker, String(this.now()), this.now()],
      )
    })
    this.publish(task.id, 'preflight.planned', { todos: plan.length, asks: asks.length })
    if (asks.length === 0) return

    const records = await this.approvalService.requestBundle(task.id, task.botId, asks, {
      reason: 'Pre-flight plan approval',
    })
    this.publish(task.id, 'approval.bundle', {
      ...(records[0]?.bundleId === undefined ? {} : { bundleId: records[0].bundleId }),
      count: records.length,
      requests: records.map((record) => ({ id: record.id, tool: record.tool, tier: record.tier })),
    })
  }

  /**
   * HX4: when a step reaches an Ask the pre-flight already stored, bind that row
   * to the step instead of asking twice. A row that expired or was decided is
   * left alone and a normal request is made.
   */
  private async adoptPreflight(params: RaiseApprovalParams): Promise<ApprovalRequestRecord | null> {
    const pending = await this.approvals.list({ taskId: params.task.id, status: 'pending' })
    const now = this.now()
    const match = pending.find(
      (row) =>
        row.tool === params.toolCall.name &&
        row.argsHash === params.argsHash &&
        row.bundleId !== undefined &&
        row.runId === undefined &&
        row.stepId === undefined &&
        row.expiresAt > now,
    )
    if (match === undefined) return null
    const adopted = await this.approvals.adopt(match.id, {
      runId: this.runIdentity(params.task),
      stepId: params.stepId,
      ...(params.todoId === undefined ? {} : { todoId: params.todoId }),
    })
    if (adopted === null) return null
    this.publish(params.task.id, 'approval.adopted', {
      requestId: adopted.id,
      ...(adopted.bundleId === undefined ? {} : { bundleId: adopted.bundleId }),
      stepId: params.stepId,
    })
    return adopted
  }

  /**
   * HX11: the harness forwards one redacted `model_call` per run at finish.
   * Persisting it here is what makes a trajectory rebuild possible; a malformed
   * payload is reported instead of thrown, so auditing never breaks a step.
   */
  private recordForwardedAudit(
    taskId: string,
    event: { readonly type: string; readonly payload: unknown },
  ): void {
    if (event.type !== 'model_call') return
    const payload = asModelCallPayload(event.payload)
    if (payload === null) {
      this.publish(taskId, 'diagnostic', { reason: 'audit.model_call_invalid' })
      return
    }
    const runId = this.activeRunIds.get(taskId)
    try {
      this.auditLog.append({
        taskId,
        type: 'model_call',
        payload,
        ...(runId === undefined ? {} : { runId }),
      })
    } catch (error) {
      this.publish(taskId, 'diagnostic', {
        reason: 'audit.model_call_failed',
        message: error instanceof Error ? error.message : 'unknown',
      })
    }
  }

  /**
   * HX6: resolve the bot's sandbox workspace, creating it once per bot and
   * re-hydrating it after a restart. With no sandbox configured this returns
   * `undefined` and steps keep using `task.workspaceDir`.
   */
  private async sandboxWorkspaceFor(task: RuntimeTask): Promise<string | undefined> {
    const sandbox = this.sandbox
    if (sandbox === undefined) return undefined
    // A bot bound to a folder the user chose keeps that folder; only a bot with
    // no folder of its own gets the managed per-bot sandbox.
    if (this.configuredWorkspace?.(task.botId) === true) return task.workspaceDir
    const root = this.sandboxRoot
    if (root === undefined || root.trim() === '') {
      throw new FatalError('A sandbox root is required to use a sandbox', { code: 'sandbox_root_missing' })
    }
    const existing = (await sandbox.list(task.botId)).find((info) => info.state !== 'destroyed')
    const info =
      existing === undefined
        ? await sandbox.create({ botId: task.botId, rootDir: root })
        : await sandbox.use(existing.id)
    this.publish(task.id, 'sandbox.ready', {
      sandboxId: info.id,
      botId: info.botId,
      workspaceDir: info.workspaceDir,
    })
    return info.workspaceDir
  }

  private async buildStepContext(
    task: RuntimeTask,
    todo: TodoItem,
    step: StepRecord,
    attempt: number,
    onRunId: (runId: string) => void,
    workspaceDir?: string,
  ): Promise<StepContext> {
    // Keyed by todo, not step row: after a crash the step row is recreated but
    // the side-effect ledger must still recognise the same work item (R8).
    const idempotencyKey = `${task.id}:${todo.id}`
    const baseInstructions = [this.safeBotInstructions(task.botId), task.instructions]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .join('\n\n')
    // HX9: read the durable artifact, fold in the todo list, write it back and
    // put the digest in front of every turn so compaction cannot drop it.
    const progress = await this.progressForTurn(task, baseInstructions)
    // M1/FB8: the single context call site. The store returns a bounded block,
    // or `''` when the feature/bot is off, so the assembled string is unchanged.
    const memoryBlock = this.memoryService.contextFor(
      task.botId,
      [task.goal, todo.title, todo.detail ?? ''].filter((part) => part.trim() !== '').join(' '),
    )
    const instructions =
      memoryBlock === ''
        ? progress.instructions
        : [progress.instructions, memoryBlock].filter((part) => part.trim() !== '').join('\n\n')
    const context: StepContext = {
      task,
      bot: this.requireBot(task.botId),
      todo,
      step,
      attempt,
      idempotencyKey,
      progress: progress.artifact,
      ...(workspaceDir === undefined ? {} : { workspaceDir }),
      ...(instructions === undefined ? {} : { instructions }),
      callTool: (call, options) =>
        this.invokeTool(task.id, call, {
          idempotencyKey:
            options?.idempotencyKey ??
            `${idempotencyKey}:${call.name}:${stableHash(stableStringify(call.input))}`,
          stepId: options?.stepId ?? step.id,
          todoId: options?.todoId ?? todo.id,
          ...(options?.runId === undefined ? {} : { runId: options.runId }),
        }),
      runSideEffect: (key, fn) => this.runSideEffect(task.id, `${idempotencyKey}:${key}`, fn),
      addTodo: (input) => this.addTodo(task.id, input),
      useRun: (runId) => onRunId(runId),
      forward: (event) => {
        this.recordForwardedAudit(task.id, event)
        this.publish(task.id, event.type, event.payload, event.ts)
      },
    }
    return context
  }

  /**
   * M1/FB8: save a successful run as a summary plus a proposed workflow. This is
   * best-effort — a full budget or an over-size entry must never turn a finished
   * task into a failure — and it is a no-op unless the bot opted in.
   */
  private captureSuccessfulRun(task: RuntimeTask): void {
    try {
      this.memoryService.recordSuccessfulRun({
        taskId: task.id,
        botId: task.botId,
        goal: task.goal,
        ...(task.instructions === undefined ? {} : { instructions: task.instructions }),
        todos: task.todos.map((todo) => ({
          title: todo.title,
          ...(todo.detail === undefined ? {} : { detail: todo.detail }),
          ...(todo.tools === undefined ? {} : { tools: todo.tools }),
        })),
      })
    } catch {
      // Memory is advisory; the task outcome is already durable.
    }
  }

  private safeBotInstructions(botId: string): string | undefined {
    const bot = this.db.get<BotRow>('SELECT * FROM bots WHERE id = ?', [botId])
    return bot?.instructions ?? undefined
  }

  private createStep(taskId: string, todo: TodoItem): StepRecord {
    return this.tx(() => {
      const row = this.db.get<{ next_seq: number }>(
        'SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM steps WHERE task_id = ?',
        [taskId],
      )
      const id = newId('step')
      const now = this.now()
      this.db.run(
        'INSERT INTO steps (id, task_id, seq, todo_id, label, state, attempts, started_at, ended_at, error, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?)',
        [id, taskId, row?.next_seq ?? 1, todo.id, todo.title, 'running', now, `${taskId}:${todo.id}`],
      )
      return this.requireStep(id)
    })
  }

  private requireStep(stepId: string): StepRecord {
    const row = this.db.get<StepRow>('SELECT * FROM steps WHERE id = ?', [stepId])
    if (!row) throw new FatalError(`Unknown step: ${stepId}`, { code: 'unknown_step' })
    return this.mapStep(row)
  }

  async listSteps(taskId: TaskId): Promise<StepRecord[]> {
    this.requireTask(taskId)
    return this.db
      .all<StepRow>('SELECT * FROM steps WHERE task_id = ? ORDER BY seq ASC', [taskId])
      .map((row) => this.mapStep(row))
  }

  private mapStep(row: StepRow): StepRecord {
    return {
      id: row.id,
      taskId: row.task_id,
      seq: row.seq,
      label: row.label,
      state: row.state as StepState,
      attempts: row.attempts,
      startedAt: row.started_at,
      ...(row.todo_id === null ? {} : { todoId: row.todo_id }),
      ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
      ...(row.error === null ? {} : { error: parseJson<TaskErrorInfo>(row.error, { kind: 'fatal', message: 'unknown' }) }),
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
    }
  }

  private finishStep(stepId: string, state: StepState, error?: TaskErrorInfo): void {
    const safeError =
      error === undefined
        ? undefined
        : { ...error, message: this.redactor.redactText(error.message) }
    this.tx(() => {
      if (state === 'running') {
        this.db.run('UPDATE steps SET state = ?, ended_at = NULL, error = NULL WHERE id = ?', [state, stepId])
        return
      }
      this.db.run('UPDATE steps SET state = ?, ended_at = ?, error = ? WHERE id = ?', [
        state,
        this.now(),
        safeError === undefined ? null : JSON.stringify(safeError),
        stepId,
      ])
    })
  }

  private setStepState(stepId: string, state: StepState): void {
    this.finishStep(stepId, state)
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    controller: AbortController,
    taskTimeout: boolean,
  ): Promise<T> {
    if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) return promise
    return await new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        controller.abort(taskTimeout ? 'task_timeout' : 'step_timeout')
        rejectPromise(
          taskTimeout
            ? new FatalError('Task timed out', { code: 'task_timeout' })
            : new RetryableError('Step timed out', { code: 'step_timeout' }),
        )
      }, Math.max(1, timeoutMs))
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolvePromise(value)
        },
        (error: unknown) => {
          clearTimeout(timer)
          rejectPromise(error)
        },
      )
    })
  }

  private backoff(attempt: number, retryAfterMs?: unknown): number {
    const base = Math.min(this.retryBaseDelayMs * 2 ** Math.max(0, attempt - 1), 5_000)
    const hint = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : 0
    return Math.max(Math.round(base * (0.5 + Math.random() / 2)), hint)
  }

  private resultOf(task: RuntimeTask, status?: RunStatus): RunResult {
    const steps = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM steps WHERE task_id = ?', [
      task.id,
    ])?.count
    const resolved: RunStatus =
      status ??
      (task.state === 'done'
        ? 'done'
        : task.state === 'cancelled'
          ? 'cancelled'
          : task.state === 'paused'
            ? 'paused'
            : task.state === 'waiting_approval'
              ? 'waiting_approval'
              : 'failed')
    return {
      taskId: task.id,
      status: resolved,
      state: task.state,
      steps: steps ?? 0,
      ...(task.lastError === undefined ? {} : { error: task.lastError }),
    }
  }

  getProgress(taskId: TaskId): TaskProgress {
    const task = this.requireTask(taskId)
    const steps = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM steps WHERE task_id = ?', [
      taskId,
    ])?.count
    const doneTodos = task.todos.filter((todo) => todo.status === 'done' || todo.status === 'skipped').length
    const current = task.todos.find((todo) => todo.status === 'in_progress' || todo.status === 'pending')
    return {
      taskId,
      state: task.state,
      totalTodos: task.todos.length,
      doneTodos,
      steps: steps ?? 0,
      attempts: task.attempts,
      ...(current === undefined ? {} : { currentTodoId: current.id }),
      ...(task.lastCheckpointId === undefined ? {} : { lastCheckpointId: task.lastCheckpointId }),
    }
  }
}

function missingStepRunner(): StepRunner {
  return {
    async run(): Promise<StepOutcome> {
      throw new FatalError('No step runner or harness is configured', { code: 'no_step_runner' })
    },
  }
}

/** A guard for the redacted `model_call` payload the harness forwards (HX11). */
function asModelCallPayload(value: unknown): ModelCallAuditPayload | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const strings = ['prompt', 'response', 'model'] as const
  const numbers = ['tokensIn', 'tokensOut', 'durationMs'] as const
  for (const key of strings) if (typeof record[key] !== 'string') return null
  for (const key of numbers) {
    if (typeof record[key] !== 'number' || !Number.isFinite(record[key])) return null
  }
  return {
    prompt: record.prompt as string,
    response: record.response as string,
    model: record.model as string,
    tokensIn: record.tokensIn as number,
    tokensOut: record.tokensOut as number,
    durationMs: record.durationMs as number,
  }
}

/** Contract ordering for risk tiers, never string comparison (HX13). */
function riskRank(tier: RiskTier): number {
  const rank = RISK_TIERS.indexOf(tier)
  return rank < 0 ? Number.POSITIVE_INFINITY : rank
}

/** Unique, trimmed titles in first-seen order (HX9 progress merge). */
function mergeTitles(base: readonly string[], extra: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of [...base, ...extra]) {
    const text = item.trim()
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

/** `appendEvent` accepts any non-empty type; the contract keeps the set open. */
function requireEventType(type: string): string {
  if (typeof type !== 'string' || type.trim() === '') {
    throw new FatalError('Event type must be a non-empty string', { code: 'invalid_event_type' })
  }
  return type
}

/** Events are persisted as JSON, so reject payloads that cannot round-trip. */
function requireEventPayload(payload: unknown): unknown {
  let encoded: string | undefined
  try {
    encoded = JSON.stringify(payload)
  } catch (error) {
    throw new FatalError(
      `Event payload is not JSON-serializable: ${error instanceof Error ? error.message : String(error)}`,
      { code: 'invalid_event_payload' },
    )
  }
  if (encoded === undefined) {
    throw new FatalError('Event payload must be JSON-serializable', { code: 'invalid_event_payload' })
  }
  return payload
}
