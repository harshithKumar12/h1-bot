import type {
  AutonomyLevel,
  BudgetLimits,
  CheckpointId,
  FeatureFlagName,
  HarnessPort,
  ModelRef,
  PermissionLevel,
  PermissionPort,
  PolicyPort,
  ProgressArtifact,
  RiskTier,
  SandboxPort,
  SecretsPort,
  Task,
  TaskId,
  TaskState,
  ToolCall,
  ToolCallResult,
} from '@h1bot/contracts'

/** A persisted bot (G1/G2). Deleting is soft so task history stays readable. */
export interface Bot {
  readonly id: string
  readonly name: string
  readonly instructions?: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
  readonly createdAt: number
  readonly updatedAt: number
  readonly deletedAt?: number
}

export interface CreateBotInput {
  readonly name: string
  readonly instructions?: string
  readonly permissionLevel?: PermissionLevel
  readonly model: ModelRef
}

export interface UpdateBotInput {
  readonly name?: string
  readonly instructions?: string | null
  readonly permissionLevel?: PermissionLevel
  readonly model?: ModelRef
}

export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'skipped'

export interface TodoItem {
  readonly id: string
  readonly title: string
  readonly detail?: string
  readonly status: TodoStatus
  /** Ids of todos that must finish first (HX8). Independent branches stay free. */
  readonly dependsOn?: readonly string[]
  /** Tools this step is expected to use; the pre-flight plan reads them (HX4). */
  readonly tools?: readonly string[]
}

export interface TodoInput {
  readonly id?: string
  readonly title: string
  readonly detail?: string
  readonly status?: TodoStatus
  readonly dependsOn?: readonly string[]
  readonly tools?: readonly string[]
}

/** Per-task durable-runner settings applied at creation (not in the frozen port). */
export interface TaskOverrides {
  readonly instructions?: string
  readonly todos?: readonly TodoInput[]
  readonly maxAttempts?: number
  readonly maxStepAttempts?: number
  readonly stepTimeoutMs?: number
  readonly taskTimeoutMs?: number
  /** Per-task hard limits (HX12); persisted with the task. */
  readonly budgetLimits?: BudgetLimits
}

export interface LeaseInfo {
  readonly owner: string
  readonly expiresAt: number
  readonly heartbeatAt: number
}

/** Contract `Task` plus the durable-runner fields S7/UI needs. */
export interface RuntimeTask extends Task {
  readonly instructions?: string
  readonly todos: readonly TodoItem[]
  readonly maxStepAttempts: number
  readonly stepTimeoutMs?: number
  readonly taskTimeoutMs?: number
  readonly idempotencyKey?: string
  readonly lease?: LeaseInfo
  /** Hard limits persisted for this task at creation (HX12). */
  readonly budgetLimits?: BudgetLimits
}

export type StepState = 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

export interface StepRecord {
  readonly id: string
  readonly taskId: TaskId
  readonly seq: number
  readonly todoId?: string
  readonly label: string
  readonly state: StepState
  readonly attempts: number
  readonly startedAt: number
  readonly endedAt?: number
  readonly error?: TaskErrorInfo
  readonly idempotencyKey?: string
}

export interface TaskErrorInfo {
  readonly kind: string
  readonly code?: string
  readonly message: string
}

export interface WorkspaceSnapshotMeta {
  readonly id: string
  readonly workspaceDir: string
  readonly dir: string
  readonly files: number
  readonly bytes: number
  readonly createdAt: number
}

export interface CheckpointRecord {
  readonly id: CheckpointId
  readonly taskId: TaskId
  readonly stepId?: string
  readonly label?: string
  readonly state: unknown
  readonly snapshot?: WorkspaceSnapshotMeta
  readonly createdAt: number
}

export interface ApprovalRecord {
  readonly id: string
  readonly taskId: TaskId
  readonly requestId: string
  readonly toolCall: ToolCall
  readonly reason: string
  readonly outcome?: 'approved' | 'rejected'
  readonly createdAt: number
  readonly resolvedAt?: number
}

export interface RevertReport {
  readonly taskId: TaskId
  readonly checkpointId: CheckpointId
  readonly restored: readonly string[]
  readonly removed: readonly string[]
}

export type RunStatus =
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'paused'
  | 'waiting_approval'
  | 'leased_elsewhere'
  | 'lease_lost'

export interface RunResult {
  readonly taskId: TaskId
  readonly status: RunStatus
  readonly state: TaskState
  readonly steps: number
  readonly error?: TaskErrorInfo
}

export interface TaskProgress {
  readonly taskId: TaskId
  readonly state: TaskState
  readonly totalTodos: number
  readonly doneTodos: number
  readonly currentTodoId?: string
  readonly steps: number
  readonly attempts: number
  readonly lastCheckpointId?: CheckpointId
}

export interface RecoveryReport {
  readonly reclaimed: readonly TaskId[]
  readonly resumable: readonly TaskId[]
  readonly waitingApproval: readonly TaskId[]
}

/** What a step implementation sees. It never receives secrets. */
export interface StepContext {
  readonly task: RuntimeTask
  readonly bot: Bot
  readonly todo: TodoItem
  readonly step: StepRecord
  readonly attempt: number
  readonly instructions?: string
  /**
   * Workspace this step must run in. Set when a `SandboxPort` is configured
   * (HX6); otherwise the runner falls back to `task.workspaceDir`.
   */
  readonly workspaceDir?: string
  /** Durable progress read at the start of this turn (HX9). */
  readonly progress?: ProgressArtifact
  readonly idempotencyKey: string
  /** Permission-gated and idempotent tool invocation (R8). */
  callTool(
    call: ToolCall,
    options?: { idempotencyKey?: string; runId?: string; stepId?: string; todoId?: string },
  ): Promise<ToolCallResult>
  /** Run a local side effect once per key; replays return the cached result. */
  runSideEffect<T>(key: string, fn: () => Promise<T>): Promise<T>
  /** Append a follow-up todo; the driver keeps working until the list is done. */
  addTodo(input: TodoInput): TodoItem
  /** Register the active harness run so `callTool` can address it. */
  useRun(runId: string): void
  /** Forward a harness event into the durable event log. */
  forward(event: { readonly type: string; readonly payload: unknown; readonly ts?: number }): void
}

export interface StepOutcome {
  /** Updates/additions to the todo list. The executed todo is marked done. */
  readonly todos?: readonly TodoInput[]
  readonly result?: unknown
  /** What the step actually spent, charged to the durable budget ledger (HX12). */
  readonly usage?: {
    readonly tokens?: number
    readonly costUsd?: number
    readonly wallClockMs?: number
    readonly toolCalls?: number
  }
}

export interface StepRunner {
  run(context: StepContext, signal: AbortSignal): Promise<StepOutcome>
}

/**
 * The narrowed authority a delegated child task holds (HX13). The child may
 * call only `allowedTools`, may never be granted a risk tier above
 * `maxRiskTier`, and its approvals belong to `approvalOwner`.
 */
export interface DelegationPolicy {
  readonly allowedTools: ReadonlySet<string>
  readonly maxRiskTier: RiskTier
  readonly approvalOwner?: string
}

/** Source of per-task delegation narrowing; absent policy means a full task. */
export interface DelegationPolicySource {
  policyFor(taskId: TaskId): DelegationPolicy | undefined
}

export interface RuntimeOptions {
  readonly dbPath: string
  /** Ports for step execution, permission gating and secret redaction. */
  readonly harness?: HarnessPort
  readonly permission?: PermissionPort
  readonly secrets?: SecretsPort
  readonly workspaceRoot?: string
  readonly ownerId?: string
  readonly leaseTtlMs?: number
  readonly heartbeatIntervalMs?: number
  readonly maxAttempts?: number
  readonly maxStepAttempts?: number
  readonly stepTimeoutMs?: number
  readonly taskTimeoutMs?: number
  readonly retryBaseDelayMs?: number
  readonly maxConcurrency?: number
  readonly snapshotDir?: string
  readonly snapshotLimits?: { readonly maxFiles?: number; readonly maxBytes?: number }
  readonly backupBeforeMigration?: boolean
  readonly migrations?: readonly import('./migrations.js').Migration[]
  readonly now?: () => number
  readonly stepRunner?: StepRunner
  readonly defaultPermission?: PermissionLevel
  readonly defaultModel?: ModelRef
  /**
   * HMAC key for scoped approval tokens. Normally absent: the runtime generates
   * one per install and keeps it in the OS credential store through
   * `SecretsPort` (never in SQLite). Tests inject a fixed key; with no
   * `SecretsPort` the key is generated per process and held in memory only.
   */
  readonly approvalKey?: string
  /** Reminder/escalation/expiry policy for approvals (HX4). */
  readonly approvalPolicy?: {
    readonly reminderAfterMs?: number
    readonly escalateAfterMs?: number
    readonly maxEscalations?: number
    readonly requestTtlMs?: number
    readonly tokenTtlMs?: number
  }
  /** Risk policy evaluated in front of every tool call (HX2). */
  readonly policy?: PolicyPort
  /** Per-bot autonomy ladder fed to the policy gate (HX15). */
  readonly autonomy?: AutonomyLevel
  /**
   * Per-bot workspace sandbox (HX6). When present, every step of a task runs in
   * that bot's sandbox folder instead of the task's raw `workspaceDir`.
   */
  readonly sandbox?: SandboxPort
  /** Parent folder for sandbox workspaces. Defaults to `workspaceRoot`. */
  readonly sandboxRoot?: string
  /**
   * Narrowed authority for delegated child tasks (HX13). `DelegationService` in
   * `@h1bot/automation` structurally satisfies this; a task with no entry is
   * unchanged.
   */
  readonly delegation?: DelegationPolicySource
  /** Default hard limits applied to every run that does not set its own (HX12). */
  readonly budgetLimits?: BudgetLimits
  /**
   * Explicit feature-flag overrides. Everything defaults to off; the only flag
   * this package reads today is `memory`, and the store stays inert unless it is
   * on *and* the bot opted in.
   */
  readonly features?: Partial<Record<FeatureFlagName, boolean>>
  /** Byte bounds for the per-bot memory store (M1/FB8). */
  readonly memory?: {
    readonly budgetBytes?: number
    readonly maxEntryBytes?: number
    readonly contextBytes?: number
  }
}
