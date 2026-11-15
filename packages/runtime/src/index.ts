/**
 * @h1bot/runtime — durable runner on local SQLite (owner: S4).
 *
 * Public surface: `DurableRuntime` (RuntimePort + bot CRUD, todo driver,
 * lease/recovery, revert), migrations, the workspace snapshotter and the types
 * S7/UI consume.
 */
export { DurableRuntime, isInternalSecretName } from './runtime.js'
export { DurableApprovalStore, approvalDatabase } from './approvals/store.js'
export type {
  ApprovalDatabase,
  DurableApprovalStoreOptions,
  StoredApprovalToken,
  TokenConsumeFailure,
  TokenConsumeResult,
} from './approvals/store.js'
export { ApprovalService } from './approvals/service.js'
export type {
  ApprovalBundleContext,
  ApprovalRequestInput,
  ApprovalServiceOptions,
  ApprovalSweepPolicy,
  ApprovalSweepResult,
  ResumePlan,
  RunStateRecord,
} from './approvals/service.js'
export { HarnessStepRunner } from './harness-step-runner.js'
export { WorkspaceSnapshotter, readWorkspaceFile } from './snapshot.js'
export { RuntimeDatabase, migrationChecksum } from './sqlite/database.js'
export type { MigrationRecord, MigrationReport, VerifyReport } from './sqlite/database.js'
export { MIGRATIONS } from './migrations.js'
export type { Migration } from './migrations.js'
export { newId, stableHash, stableStringify, sleep } from './util.js'
export {
  SqliteAuditLog,
  AUDIT_KINDS,
  type AuditAppendInput,
  type AuditKind,
  type AuditQuery,
  type AuditRecord,
  type ApprovalAuditPayload,
  type ModelCallAuditPayload,
  type StateChangeAuditPayload,
  type ToolCallAuditPayload,
} from './audit/audit-log.js'
export { buildTrajectory, type Trajectory, type TrajectoryStep, type TrajectoryTotals } from './audit/trajectory.js'
export { SqliteProgressStore, type ProgressWriteResult } from './audit/sqlite-progress.js'
export { DurableBudgetStore } from './budgets/durable-budget.js'
export { TodoGraph, type TodoGraphItem, type TodoGraphValidation } from './scheduler/todo-graph.js'
export { TakeOverController, SqliteTakeOverStore, type TakeOverLeaseRecord } from './scheduler/take-over.js'
export {
  MemoryService,
  MemoryError,
  MEMORY_KINDS,
  MEMORY_STATUSES,
  DEFAULT_MEMORY_BUDGET_BYTES,
  DEFAULT_MEMORY_ENTRY_BYTES,
  DEFAULT_MEMORY_CONTEXT_BYTES,
  toFtsQuery,
} from './memory/service.js'
export type {
  LearnedWorkflowTemplate,
  MemoryDatabase,
  MemoryErrorCode,
  MemoryExport,
  MemoryKind,
  MemorySearchOptions,
  MemoryServiceOptions,
  MemoryStatus,
  MemoryUpdate,
  MemoryUsage,
  MemoryWriteInput,
  StoredMemoryEntry,
  SuccessfulRunSummary,
} from './memory/service.js'
export type {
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
  DelegationPolicy,
  DelegationPolicySource,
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
  TodoStatus,
  UpdateBotInput,
  WorkspaceSnapshotMeta,
} from './types.js'
