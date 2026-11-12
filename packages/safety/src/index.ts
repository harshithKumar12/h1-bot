/**
 * @h1bot/safety — owns: S6.
 *
 * Contents:
 * - permission levels, the policy matrix and the permission engine (P2, P6)
 * - human-approval gate with single-use, fingerprinted approvals (P1, P4)
 * - bounded workspace and the workspace journal (P3, R10 workspace side)
 * - safe tool execution behind the engine (P5)
 * - OS credential store access and redaction (P14, P15)
 * - the loopback API guard (P7–P13)
 */
export const PACKAGE = '@h1bot/safety'
export const OWNER = 'S6'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

// Errors
export {
  ApprovalRequiredError,
  SafetyError,
  isSafetyError,
  safeErrorMessage,
  type SafetyErrorCode,
} from './errors.js'

// Shared types
export { RISK_ORDER } from './types.js'
export type {
  PermissionEvaluation,
  PlatformName,
  ToolAuditEntry,
  ToolCategory,
  ToolProfile,
  ToolRisk,
} from './types.js'

// Permission levels and policy
export {
  LEVEL_CAPABILITIES,
  REASON,
  explainReason,
  explainReasons,
  isPermissionLevel,
  levelRule,
  type LevelRule,
} from './permissions/levels.js'
export {
  BUILTIN_TOOL_PROFILES,
  ToolRegistry,
  createDefaultToolRegistry,
} from './permissions/categories.js'
export { PermissionPolicy, type PermissionPolicyOptions } from './permissions/policy.js'
export {
  assessShellCommand,
  describeShellReason,
  readShellArgv,
  tokenizeCommandString,
  type ShellArgvError,
  type ShellArgvOk,
  type ShellArgvResult,
  type ShellAssessment,
  type ShellAssessmentOptions,
  type ShellTier,
} from './permissions/shell-commands.js'

// Risk tiers, the autonomy ladder and the tiered policy (HX15)
export {
  AUTONOMY_LADDER,
  BLOCKED_TOOL_NAMES,
  DEFAULT_PACKAGE_REGISTRIES,
  POLICY_CODES,
  POLICY_FILE_PATHS,
  PROGRAM_RULES,
  RISK_TIER_TABLE,
  TIER_RANK,
  TOOL_RULES,
  type AutonomyRule,
  type ProgramRule,
  type TierDefinition,
  type ToolRule,
} from './permissions/risk-tiers.js'
export { TieredPolicy, type TieredPolicyOptions } from './permissions/tiered-policy.js'
export { PolicyPermissionGate, type PolicyPermissionGateOptions } from './permissions/policy-gate.js'

// Approval gate
export {
  ApprovalGate,
  InMemoryApprovalStore,
  fingerprintToolCall,
  type AlwaysApproveFlag,
  type AlwaysApproveScope,
  type ApprovalDecider,
  type ApprovalGateOptions,
  type ApprovalRecord,
  type ApprovalRequestOptions,
  type ApprovalStatus,
  type ApprovalStore,
  type DecideOptions,
} from './permissions/approval-gate.js'

// Permission engine
export {
  PermissionEngine,
  type AuthorizeOptions,
  type PermissionEngineOptions,
  type PermissionGrant,
} from './permissions/engine.js'

// Workspace
export {
  isAbsolutePath,
  isWithinPath,
  normalizeWorkspaceRoot,
  relativeToWorkspace,
  resolveWorkspacePath,
  type PathOptions,
} from './workspace/paths.js'
export {
  BoundedWorkspace,
  nodeWorkspaceFs,
  type BoundedWorkspaceOptions,
  type DirectoryEntry,
  type EntryType,
  type FileEncoding,
  type ListResult,
  type ReadResult,
  type RemoveResult,
  type StatResult,
  type StatsLike,
  type WorkspaceFs,
  type WriteResult,
} from './workspace/bounded-workspace.js'
export {
  InMemorySnapshotStore,
  WorkspaceJournal,
  type RevertFailure,
  type RevertResult,
  type SnapshotEntry,
  type WorkspaceJournalOptions,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotStore,
} from './workspace/journal.js'

// Execution
export {
  EXECUTABLE_TOOLS,
  hasToolSchema,
  readBoolean,
  readOptionalNumber,
  readOptionalString,
  readString,
  validateToolInput,
} from './execution/tool-input.js'
export {
  DEFAULT_SHELL_OUTPUT_LIMIT,
  DEFAULT_SHELL_TIMEOUT_MS,
  assertProgramInsideWorkspace,
  resolveShellCwd,
  runShellCommand,
  type ShellRunOptions,
  type ShellRunResult,
} from './execution/shell-runner.js'
export {
  describeInstallSafety,
  hardenPackageInstall,
  type InstallHardened,
  type InstallRejectReason,
  type InstallRejected,
  type InstallSafety,
  type InstallUnchanged,
} from './execution/install-safety.js'
export {
  SafeExecutor,
  type ExecuteOptions,
  type SafeExecutorOptions,
  type ToolExecutionResult,
} from './execution/safe-executor.js'

// Redaction
export {
  REDACTION_PLACEHOLDER,
  Redactor,
  createRedactedLogger,
  redactEventEnvelope,
  type LogSink,
  type RedactedLogger,
  type RedactorOptions,
} from './redaction/redactor.js'

// Secrets
export {
  SECRET_INDEX_ACCOUNT,
  SECRET_TARGET_PREFIX,
  decodeSecretValue,
  encodeSecretValue,
  validateSecretKey,
  validateSecretValue,
} from './secrets/keys.js'
export { InMemorySecretStore } from './secrets/memory.js'
export { RedactingSecrets } from './secrets/redacting.js'
export {
  nodeCommandRunner,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from './secrets/command-runner.js'
export {
  WindowsCredentialManagerSecrets,
  type WindowsCredentialManagerOptions,
} from './secrets/windows.js'
export { MacKeychainSecrets, type MacKeychainOptions } from './secrets/macos.js'
export {
  createOsSecrets,
  isSecretStorePlatform,
  type CreateOsSecretsOptions,
  type OsSecretStore,
} from './secrets/os.js'

// Local API guard
export { LAUNCH_TOKEN_PREFIX, createLaunchToken, isWellFormedLaunchToken, timingSafeEqualString } from './local-api/token.js'
export {
  API_CONTENT_SECURITY_POLICY,
  UI_CONTENT_SECURITY_POLICY,
  guardResponseHeaders,
  type ResponseHeaderOptions,
} from './local-api/headers.js'
export {
  LocalApiGuard,
  assertLoopbackBind,
  createLocalApiGuard,
  isLoopbackHostname,
  redactRequestHeaders,
  type GuardDecision,
  type GuardNext,
  type GuardRequest,
  type GuardResponse,
  type LocalApiGuardOptions,
} from './local-api/guard.js'

// Child-process environment allow-list
export { childEnvironment } from './util/child-env.js'
export { fingerprintValue, stableStringify } from './util/canonical.js'
