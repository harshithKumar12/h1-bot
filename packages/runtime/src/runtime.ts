import { hostname } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  assertTransition,
  canTransition,
  FatalError,
  isH1BotError,
  isTerminal,
  makeEvent,
  NeedsApprovalError,
  PERMISSION_LEVELS,
  RetryableError,
} from '@h1bot/contracts'
import type {
  ApprovalOutcome,
  CheckpointData,
  CheckpointId,
  CreateTaskInput,
  EventEnvelope,
  HarnessPort,
  H1BotError,
  ModelRef,
  PermissionContext,
  PermissionLevel,
  PermissionPort,
  RuntimePort,
  SecretsPort,
  TaskFilter,
  TaskId,
  TaskState,
  ToolCall,
  ToolCallResult,
} from '@h1bot/contracts'
import { Redactor } from '@h1bot/safety'
import { HarnessStepRunner } from './harness-step-runner.js'
import { MIGRATIONS } from './migrations.js'
import { WorkspaceSnapshotter } from './snapshot.js'
import { RuntimeDatabase, type VerifyReport } from './sqlite/database.js'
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

function extractApprovalToolCall(error: NeedsApprovalError): ToolCall {
  const details = error.details
  if (details !== null && typeof details === 'object' && 'toolCall' in details) {
    const call = (details as { toolCall?: unknown }).toolCall
    if (call !== null && typeof call === 'object' && 'name' in call) {
      const record = call as { name: unknown; input?: unknown }
      return { name: String(record.name), input: record.input ?? null }
    }
  }
  return { name: 'step', input: { reason: error.message } }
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
  private readonly stepRunner: StepRunner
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
  private readonly approvalWaiters = new Map<string, (outcome: ApprovalOutcome) => void>()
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
  }

  /** Opens the database, applies safe migrations and prepares redaction. */
  static async open(options: RuntimeOptions): Promise<DurableRuntime> {
    const runtime = new DurableRuntime(options)
    await runtime.refreshRedaction()
    return runtime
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
    return this.tx(() => this.transitionUnsafe(taskId, to))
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
    if (to === 'done') this.emitUnsafe(taskId, 'task.done', { attempts })
    if (to === 'cancelled') this.emitUnsafe(taskId, 'task.cancelled', { from: task.state })
    return this.requireTask(taskId)
  }

  private async failTask(taskId: string, error: unknown): Promise<RuntimeTask> {
    const task = this.requireTask(taskId)
    if (isTerminal(task.state)) return task
    const info = toTaskError(error)
    return this.tx(() => {
      this.db.run("UPDATE steps SET state = 'failed', ended_at = ? WHERE task_id = ? AND state = 'running'", [
        this.now(),
        taskId,
      ])
      if (!canTransition(task.state, 'failed')) return this.requireTask(taskId)
      return this.transitionUnsafe(taskId, 'failed', info)
    })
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
    return task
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
    const running = await this.listTasks({ state: 'running' })
    const queued = await this.listTasks({ state: 'queued' })
    const waiting = await this.listTasks({ state: 'waiting_approval' })
    const resumable = [...running.map((task) => task.id), ...queued.map((task) => task.id)]
    return { reclaimed, resumable, waitingApproval: waiting.map((task) => task.id) }
  }

  // ----------------------------------------------------------------- approvals

  async approve(taskId: TaskId, requestId: string, outcome: ApprovalOutcome): Promise<void> {
    this.requireTask(taskId)
    const approval = this.getApproval(taskId, requestId)
    if (!approval) {
      throw new FatalError(`Unknown approval request: ${requestId}`, { code: 'unknown_approval' })
    }
    if (approval.outcome !== undefined && approval.outcome !== outcome) {
      throw new FatalError('Approval request was already resolved differently', {
        code: 'approval_already_resolved',
      })
    }

    this.tx(() => {
      if (approval.outcome === undefined) {
        this.db.run('UPDATE approvals SET outcome = ?, resolved_at = ? WHERE task_id = ? AND request_id = ?', [
          outcome,
          this.now(),
          taskId,
          requestId,
        ])
        this.emitUnsafe(taskId, 'approval.resolved', { requestId, outcome })
        const task = this.requireTask(taskId)
        if (task.state === 'waiting_approval') {
          if (outcome === 'approved') {
            this.transitionUnsafe(taskId, 'running')
          } else {
            this.transitionUnsafe(taskId, 'failed', {
              kind: 'fatal',
              code: 'approval_rejected',
              message: 'A human rejected the approval request',
            })
          }
        }
      }
    })

    const waiter = this.approvalWaiters.get(this.approvalKey(taskId, requestId))
    if (waiter) {
      this.approvalWaiters.delete(this.approvalKey(taskId, requestId))
      waiter(outcome)
    }
  }

  getApproval(taskId: TaskId, requestId: string): ApprovalRecord | null {
    const row = this.db.get<ApprovalRow>('SELECT * FROM approvals WHERE task_id = ? AND request_id = ?', [
      taskId,
      requestId,
    ])
    return row ? this.mapApproval(row) : null
  }

  async listApprovals(taskId: TaskId): Promise<ApprovalRecord[]> {
    this.requireTask(taskId)
    return this.db
      .all<ApprovalRow>('SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at ASC', [taskId])
      .map((row) => this.mapApproval(row))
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

  private latestApproval(taskId: string): ApprovalRecord | null {
    const row = this.db.get<ApprovalRow>(
      'SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      [taskId],
    )
    return row ? this.mapApproval(row) : null
  }

  private approvalKey(taskId: string, requestId: string): string {
    return `${taskId}:${requestId}`
  }

  private async requestApprovalDurable(
    task: RuntimeTask,
    call: ToolCall,
    reason: string,
    keySeed: string,
  ): Promise<ApprovalOutcome> {
    const requestId = `ap_${stableHash(keySeed)}`
    const existing = this.getApproval(task.id, requestId)
    if (existing?.outcome !== undefined) return existing.outcome

    if (!existing) {
      const pending = this.db.get<ApprovalRow>(
        'SELECT * FROM approvals WHERE task_id = ? AND outcome IS NULL LIMIT 1',
        [task.id],
      )
      if (pending && pending.request_id !== requestId) {
        throw new FatalError('Another approval request is already pending for this task', {
          code: 'approval_pending',
        })
      }
      this.tx(() => {
        this.db.run(
          'INSERT INTO approvals (id, task_id, request_id, tool_call, reason, outcome, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)',
          [newId('approval'), task.id, requestId, JSON.stringify(this.redactor.redact(call)), reason, this.now()],
        )
        this.emitUnsafe(task.id, 'approval.request', { requestId, toolCall: call, reason })
        const current = this.requireTask(task.id)
        if (current.state === 'running') this.transitionUnsafe(task.id, 'waiting_approval')
      })
    }

    return this.waitForApproval(task.id, requestId)
  }

  private waitForApproval(taskId: string, requestId: string): Promise<ApprovalOutcome> {
    const current = this.getApproval(taskId, requestId)
    if (current?.outcome !== undefined) return Promise.resolve(current.outcome)
    if (isTerminal(this.requireTask(taskId).state)) return Promise.resolve('rejected')

    return new Promise<ApprovalOutcome>((resolveOutcome) => {
      const key = this.approvalKey(taskId, requestId)
      this.approvalWaiters.set(key, resolveOutcome)
      // Close the race where a decision landed between the read and the set.
      const latest = this.getApproval(taskId, requestId)
      if (latest?.outcome !== undefined || isTerminal(this.requireTask(taskId).state)) {
        this.approvalWaiters.delete(key)
        resolveOutcome(latest?.outcome ?? 'rejected')
      }
    })
  }

  private resolveApprovals(taskId: string, outcome: ApprovalOutcome): void {
    const prefix = `${taskId}:`
    for (const [key, resolveOutcome] of this.approvalWaiters) {
      if (!key.startsWith(prefix)) continue
      this.approvalWaiters.delete(key)
      resolveOutcome(outcome)
    }
  }

  // ---------------------------------------------------------------- cancellation

  async cancel(taskId: TaskId): Promise<RuntimeTask> {
    const task = this.requireTask(taskId)
    if (isTerminal(task.state)) return task
    const updated = this.tx(() => {
      this.db.run("UPDATE steps SET state = 'cancelled', ended_at = ? WHERE task_id = ? AND state = 'running'", [
        this.now(),
        taskId,
      ])
      const pending = this.db.all<{ request_id: string }>(
        'SELECT request_id FROM approvals WHERE task_id = ? AND outcome IS NULL',
        [taskId],
      )
      for (const approval of pending) {
        this.db.run('UPDATE approvals SET outcome = ?, resolved_at = ? WHERE task_id = ? AND request_id = ?', [
          'rejected',
          this.now(),
          taskId,
          approval.request_id,
        ])
        this.emitUnsafe(taskId, 'approval.resolved', {
          requestId: approval.request_id,
          outcome: 'rejected',
        })
      }
      return this.transitionUnsafe(taskId, 'cancelled')
    })

    this.activeRuns.get(taskId)?.controller.abort('cancelled')
    this.resolveApprovals(taskId, 'rejected')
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
    this.resolveApprovals(taskId, 'rejected')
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

  /** Permission-gated, idempotent tool call (R8/R9). */
  async invokeTool(
    taskId: TaskId,
    call: ToolCall,
    options: { idempotencyKey?: string; runId?: string } = {},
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

    if (!this.permission) {
      throw new FatalError('No permission engine is configured', { code: 'permission_unavailable' })
    }
    const context: PermissionContext = {
      botId: bot.id,
      taskId,
      workspaceDir: task.workspaceDir,
      level: task.permissionLevel,
    }
    const decision = await this.permission.check(context, call)
    this.publish(taskId, 'tool.call', { call, decision })
    if (decision === 'deny') {
      this.publish(taskId, 'tool.result', { call: call.name, denied: true })
      throw new FatalError(`Tool call denied: ${call.name}`, { code: 'tool_denied' })
    }
    if (decision === 'ask') {
      const outcome = await this.requestApprovalDurable(
        this.requireTask(taskId),
        call,
        `Tool call requires approval: ${call.name}`,
        `${taskId}:tool:${key}`,
      )
      if (outcome !== 'approved') {
        this.publish(taskId, 'tool.result', { call: call.name, rejected: true })
        throw new FatalError('Approval rejected', { code: 'approval_rejected' })
      }
    }

    if (!this.harness) {
      throw new FatalError('No harness is configured', { code: 'harness_unavailable' })
    }
    const runId = options.runId ?? this.activeRunIds.get(taskId)
    if (!runId) {
      throw new FatalError('No active harness run for this task', { code: 'no_active_run' })
    }

    this.writeLedger(fullKey, { status: 'pending', at: this.now() })
    try {
      const result = await this.harness.callTool({ runId, call, idempotencyKey: key })
      this.writeLedger(fullKey, { status: 'done', result, at: this.now() })
      this.publish(taskId, 'tool.result', { call: call.name, ok: result.ok, cached: false })
      return result
    } catch (error) {
      this.deleteLedger(fullKey)
      throw error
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
      const pending = this.latestApproval(taskId)
      if (pending && pending.outcome === undefined) return this.resultOf(task, 'waiting_approval')
      if (pending?.outcome === 'rejected') return this.resultOf(task, 'failed')
      task = await this.transition(taskId, 'running')
    }

    if (task.state === 'failed' && task.attempts >= task.maxAttempts) {
      this.publish(taskId, 'diagnostic', { reason: 'attempts_exhausted', attempts: task.attempts })
      return this.resultOf(task, 'failed')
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

      const deadline =
        task.taskTimeoutMs !== undefined && task.taskTimeoutMs > 0
          ? task.createdAt + task.taskTimeoutMs
          : undefined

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

        const open = task.todos.find((todo) => todo.status === 'pending' || todo.status === 'in_progress')
        if (!open) {
          task = await this.transition(taskId, 'done')
          return this.resultOf(task, 'done')
        }

        await this.executeStep(task, open, controller.signal, deadline, (id) => {
          runId = id
          this.activeRunIds.set(taskId, id)
        })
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
  ): Promise<void> {
    let step = this.findRunningStep(task.id, todo.id)
    if (step) {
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
    for (;;) {
      if (signal.aborted) {
        this.finishStep(step.id, 'cancelled')
        return
      }
      const current = this.requireTask(task.id)
      if (current.state === 'cancelled') {
        this.finishStep(step.id, 'cancelled')
        return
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
        const context = this.buildStepContext(current, todo, step, attempt, (id) => {
          this.activeRunIds.set(task.id, id)
          onRunId(id)
        })
        const stepPromise = this.stepRunner.run(context, attemptController.signal)
        const outcome = await this.withTimeout(stepPromise, timeoutMs, attemptController, timeoutIsTask)

        if (signal.aborted) {
          this.finishStep(step.id, 'cancelled')
          return
        }
        const after = this.requireTask(task.id)
        if (after.state === 'cancelled') {
          this.finishStep(step.id, 'cancelled')
          return
        }
        const todos = this.applyStepOutcome(after.todos, todo, outcome.todos)
        this.tx(() => this.saveTodosUnsafe(task.id, todos))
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
        return
      } catch (error) {
        if (signal.aborted) {
          this.finishStep(step.id, 'cancelled')
          return
        }
        const after = this.requireTask(task.id)
        if (after.state === 'cancelled') {
          this.finishStep(step.id, 'cancelled')
          return
        }

        const h1 = asH1BotError(error)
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
          // Keep the step running: if the process dies while waiting, recovery
          // reuses this row and the same todo-scoped idempotency key.
          const outcome = await this.requestApprovalDurable(
            this.requireTask(task.id),
            extractApprovalToolCall(h1),
            h1.message,
            `${task.id}:${step.id}:approval`,
          )
          if (signal.aborted) {
            this.finishStep(step.id, 'cancelled')
            return
          }
          if (outcome === 'approved') continue
          this.finishStep(step.id, 'failed', info)
          throw new FatalError('Approval rejected', { code: 'approval_rejected' })
        }

        this.finishStep(step.id, 'failed', info)

        if (h1.kind === 'retryable' && attempt < current.maxStepAttempts) {
          const delay = this.backoff(attempt)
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
            return
          }
          this.setStepState(step.id, 'running')
          continue
        }

        throw h1
      } finally {
        signal.removeEventListener('abort', onOuterAbort)
      }
    }
  }

  private buildStepContext(
    task: RuntimeTask,
    todo: TodoItem,
    step: StepRecord,
    attempt: number,
    onRunId: (runId: string) => void,
  ): StepContext {
    // Keyed by todo, not step row: after a crash the step row is recreated but
    // the side-effect ledger must still recognise the same work item (R8).
    const idempotencyKey = `${task.id}:${todo.id}`
    const instructions = [this.safeBotInstructions(task.botId), task.instructions]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .join('\n\n')
    const context: StepContext = {
      task,
      bot: this.requireBot(task.botId),
      todo,
      step,
      attempt,
      idempotencyKey,
      ...(instructions === '' ? {} : { instructions }),
      callTool: (call, options) =>
        this.invokeTool(task.id, call, {
          idempotencyKey:
            options?.idempotencyKey ??
            `${idempotencyKey}:${call.name}:${stableHash(stableStringify(call.input))}`,
          ...(options?.runId === undefined ? {} : { runId: options.runId }),
        }),
      runSideEffect: (key, fn) => this.runSideEffect(task.id, `${idempotencyKey}:${key}`, fn),
      addTodo: (input) => this.addTodo(task.id, input),
      useRun: (runId) => onRunId(runId),
      forward: (event) => {
        this.publish(task.id, event.type, event.payload, event.ts)
      },
    }
    return context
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

  private findRunningStep(taskId: string, todoId: string): StepRecord | null {
    const row = this.db.get<StepRow>(
      "SELECT * FROM steps WHERE task_id = ? AND todo_id = ? AND state = 'running' ORDER BY seq DESC LIMIT 1",
      [taskId, todoId],
    )
    return row ? this.mapStep(row) : null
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

  private backoff(attempt: number): number {
    return Math.min(this.retryBaseDelayMs * 2 ** Math.max(0, attempt - 1), 5_000)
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
