/**
 * Renderer-safe bridge to the loopback runtime server. Nothing in this barrel
 * imports `node:*`, so it can be bundled into the Electron renderer.
 */
export { LocalApiClient, LocalApiError, parseSseJson, type FetchLike, type LocalApiTarget } from './http.js'
export { SseParser, type SseMessage } from './sse.js'
export { HttpRuntimePort } from './runtime-port.js'
export { HttpSecretsPort } from './secrets-port.js'
export { HttpPairingClient, HttpPairingStatusClient, HttpSettingsClient, type PairingStatusView, type RuntimeSettingsView } from './pairing.js'
export { HttpEntitlementPort, type PlanSnapshotView } from './entitlement.js'
export { eventsToThread, eventToThreadItem, summariseToolCall, type TaskHints } from './threads.js'
export {
  HttpHarnessClient,
  type ApprovalTickView,
  type AuditRecordView,
  type BudgetView,
  type HarnessApprovalDecisionInput,
  type PolicyDecisionView,
  type TakeOverDecisionView,
  type TakeOverLeaseView,
  type TakeOverResultView,
  type WhyAutoApprovedView,
} from './harness.js'
export {
  HttpDesktopBackend,
  createLiveDesktop,
  readInjectedServer,
  type CheckpointDiffView,
  type CheckpointFileChangeView,
  type CheckpointFileStatusView,
  type CheckpointRevertView,
  type CheckpointSummaryView,
  type LiveDesktop,
  type LiveDesktopOptions,
  type McpServerView,
  type McpToolView,
  type TriggerView,
  type WorkflowRunView,
  type WorkflowView,
  type WorkspaceEntryTypeView,
  type WorkspaceTreeEntryView,
  type WorkspaceTreeQuery,
  type WorkspaceTreeView,
} from './live.js'
