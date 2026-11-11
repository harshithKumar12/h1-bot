/**
 * @h1bot/runtime — durable runner on local SQLite (owner: S4).
 *
 * Public surface: `DurableRuntime` (RuntimePort + bot CRUD, todo driver,
 * lease/recovery, revert), migrations, the workspace snapshotter and the types
 * S7/UI consume.
 */
export { DurableRuntime } from './runtime.js'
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
