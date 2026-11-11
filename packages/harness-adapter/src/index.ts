/**
 * @h1bot/harness-adapter — owns: S5.
 *
 * The only package allowed to import vendored OpenCode internals. It exposes
 * the frozen HarnessPort and nothing else crosses the seam.
 */
export const PACKAGE = '@h1bot/harness-adapter'
export const OWNER = 'S5'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

export { OpenCodeHarnessAdapter, createHarnessAdapter } from './adapter.js'
export { PermissionGate, type PermissionGateResult, type PermissionDenialCode } from './permission-gate.js'
export {
  createPermissionPlugin,
  enforceToolCall,
  type PermissionPlugin,
  type PermissionPluginContext,
} from './permission-plugin.js'
export { RunEventMapper, type MappedVendorEvent, type TerminalOutcome, type MapperIdentity } from './event-mapper.js'
export {
  classifyVendorError,
  toContractError,
  vendorErrorMessage,
  type VendorErrorClass,
  type VendorSessionErrorLike,
} from './error-mapping.js'
export { buildRunPrompt, buildRunTitle } from './prompt.js'
export { redact, safeMessage } from './redact.js'
export {
  buildHarnessConfig,
  openAICompatibleProviderFromEnv,
  resolveApiKey,
  type BuildConfigInput,
  type EnvProviderConfig,
  type EnvProviderInput,
  type HarnessCoreConfig,
  type ModelConfigEntry,
  type ProviderConfigEntry,
} from './provider/config.js'
export {
  DEFAULT_PROVIDER_SPECS,
  DEEPSEEK_PROVIDER,
  DEEPSEEK_V41_FLASH,
  ProviderRegistry,
  defineOpenAICompatibleProvider,
  type ModelReasoningSpec,
  type ModelSpec,
  type ProviderSpec,
  type ResolvedProvider,
} from './provider/registry.js'
export {
  ProgressLedger,
  PROGRESS_DIGEST_MARKER,
  compactionDigest,
  guardCompaction,
  type CompactionGuardResult,
  type ProgressLedgerOptions,
  type ProgressLedgerPort,
  type ProgressTurnInput,
  type ProgressTurnResult,
} from './context/progress-ledger.js'
export { redactModelExchange, type ModelExchangeAudit, type ModelExchangeInput } from './context/model-audit.js'
export { createEmbeddedCoreHost } from './core/embedded-host.js'
export type {
  ActiveRun,
  CoreHost,
  CoreHostFactory,
  CoreHostFactoryInput,
  CoreSessionInput,
  HarnessAdapterOptions,
  ProviderRuntimeOverrides,
  ToolExecutor,
  VendorEvent,
} from './types.js'
