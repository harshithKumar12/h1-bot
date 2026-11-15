/**
 * @h1bot/runtime-server — owns: S7.
 *
 * Loopback-only HTTP/SSE server wiring the desktop UI to the durable runtime
 * (S4), the harness adapter (S5) and the safety guard (S6). Public surface:
 * `startLocalServer` for the app, `createRequestHandler` for tests and tools,
 * and the supporting services (instance lock, cached entitlement, approvals,
 * event hub, diagnostics).
 */
export const PACKAGE = '@h1bot/runtime-server'
export const OWNER = 'S7'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

export { startLocalServer, type LocalServerHandle, type StartLocalServerOptions } from './app.js'
export {
  DevEnvError,
  DevEnvSecrets,
  createDevEnvRedactor,
  createDevEnvSecrets,
  isDevEnvEnabled,
  isPackagedBuild,
  loadDevEnv,
  parseEnvFile,
  providerFromDevEnv,
  type DevEnvSettings,
  type DevRedactionValue,
  type LoadDevEnvOptions,
} from './dev-env.js'
export { createRequestHandler, type LocalServerOptions } from './server.js'
export { loadServerConfig, linkConfig, DEFAULT_API_BASE_URL, type LinkConfig, type ServerConfig } from './config.js'
export { LocalServerError, badRequest, conflict, notFound, planBlocked, serviceUnavailable } from './errors.js'
export {
  InstanceLock,
  InstanceLockedError,
  defaultIsAlive,
  inspectLock,
  type LockRecord,
  type LockStatus,
} from './instance-lock.js'
export {
  ControlPlaneClient,
  ControlPlaneError,
  type ControlPlaneAccount,
  type ControlPlanePairedDevice,
  type ControlPlanePairInput,
} from './control-plane.js'
export { EntitlementService, type EntitlementCheck, type PlanSnapshot } from './entitlement.js'
export {
  DevicePairingService,
  type PairDeviceInput,
  type PairingServiceOptions,
  type PairingState,
  type PairingStatus,
} from './pairing-service.js'
export { SETTING_KEYS, SettingsStore, type RuntimeSettings } from './settings.js'
export {
  DEFAULT_TRANSCRIPTION_MAX_BYTES,
  DEFAULT_TRANSCRIPTION_MODEL,
  TranscriptionService,
  silentWavProbe,
  transcriptionEndpoint,
  type TranscriptionCapability,
  type TranscriptionInput,
  type TranscriptionServiceOptions,
  type TranscriptionSettings,
  type TranscriptionStatus,
} from './transcription.js'
export { ApprovalBroker, type ApprovalBrokerOptions, type ApprovalView } from './approvals.js'
export {
  HarnessApprovalService,
  type ApprovalTickResult,
  type HarnessApprovalServiceOptions,
  type PreflightBundleOptions,
  type PreflightBundleResult,
} from './approval-service.js'
export { wireHarness, type HarnessBridge, type HarnessBridgeOptions } from './bridge.js'
export { BudgetedStepRunner, type BudgetedStepRunnerOptions } from './budget-runner.js'
export { RuntimeEventHub, type EventFilter, type EventListener } from './event-hub.js'
export {
  AutomationEventFeed,
  AutomationService,
  toRoutineView,
  type AutomationServiceOptions,
  type RoutineView,
} from './automation.js'
export { BotWorkspaceStore } from './workspace-store.js'
export { BrowserService, type BrowserServiceOptions, type BrowserStatusView } from './browser.js'
export { SqliteAutomationStore } from './automation-store.js'
export {
  CheckpointService,
  type CheckpointDiff,
  type CheckpointFileChange,
  type CheckpointFileStatus,
  type CheckpointRevert,
  type CheckpointSummary,
} from './checkpoints.js'
export {
  readWorkspaceTree,
  type WorkspaceTree,
  type WorkspaceTreeEntry,
  type WorkspaceTreeOptions,
} from './workspace-tree.js'
export { buildDiagnostics, type DiagnosticsSources } from './diagnostics.js'
export {
  doneTodos,
  initialsOf,
  tintFor,
  toAccountView,
  toBotView,
  toTaskSummary,
  type AccountView,
  type AvatarTint,
  type BotStatus,
  type BotView,
  type DiagnosticsExport,
  type DiagnosticsReport,
  type LinkView,
  type ServerInfo,
  type TaskDetail,
  type TaskSummary,
} from './views.js'
