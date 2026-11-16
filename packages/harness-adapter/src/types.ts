import type {
  EventEnvelope,
  CredentialBroker,
  HarnessStartOptions,
  H1BotError,
  ModelRef,
  PermissionContext,
  PermissionPort,
  SecretsPort,
  ToolCall,
  ToolCallResult,
} from '@h1bot/contracts'
import type { ProviderRegistry } from './provider/registry.js'
import type { PermissionGate } from './permission-gate.js'
import type { RunEventMapper } from './event-mapper.js'

/**
 * Minimal structural shape of a vendored OpenCode event. The adapter never
 * imports vendored types: everything that crosses the seam is plain data, so
 * the adapter stays a thin translator and the core can be swapped in tests.
 */
export interface VendorEvent {
  readonly type: string
  readonly id?: string
  readonly created?: number
  readonly data?: Readonly<Record<string, unknown>>
}

/** How a run reaches the vendored harness. One host per run keeps runs isolated. */
export interface CoreHost {
  /** Create the vendor session and admit the first prompt. */
  readonly start: (input: CoreSessionInput) => Promise<{ readonly sessionId: string }>
  /** Cooperative stop; must be idempotent. */
  readonly interrupt: () => Promise<void>
  /** Release the host. Idempotent. */
  readonly close: () => Promise<void>
}

export interface CoreSessionInput {
  readonly workspaceDir: string
  readonly model: ModelRef
  /** Full prompt text, already including standing instructions. */
  readonly prompt: string
  readonly title: string
}

/**
 * Builds a CoreHost. Production uses `createEmbeddedCoreHost` (the vendored
 * SDK); tests inject a fake. This is H1's whole seam.
 */
export type CoreHostFactory = (input: CoreHostFactoryInput) => Promise<CoreHost>

export interface CoreHostFactoryInput {
  /** JSON config handed to the vendored core. Contains the API key; never log it. */
  readonly config: Readonly<Record<string, unknown>>
  readonly workspaceDir: string
  /** Called for every vendor event for this host. */
  readonly onEvent: (event: VendorEvent) => void
  /** Every core tool call is authorised through this gate before it runs (H5). */
  readonly gate: PermissionGate
  /** Redacts key material from any host-level error text. */
  readonly redactText: (text: string) => string
}

/** Optional out-of-band tool execution. The agent loop owns in-loop execution. */
export interface ToolExecutor {
  execute(run: { readonly runId: string; readonly taskId: string; readonly botId: string }, call: ToolCall): Promise<ToolCallResult>
}

/** Per-provider knobs that are not part of the frozen HarnessStartOptions. */
export interface ProviderRuntimeOverrides {
  /** `null` disables reasoning for this provider. */
  readonly reasoningEffort?: string | null
  /** `false` forces one tool call per model turn (host-forced sequential tools). */
  readonly parallelToolCalls?: boolean
  /** Overrides the registry base URL (e.g. a local gateway). */
  readonly baseUrl?: string
}

export interface HarnessAdapterOptions {
  readonly secrets: SecretsPort
  readonly permission: PermissionPort
  /**
   * Credential broker (HX16). When present, the provider key is leased for the
   * life of one run and revoked when the run finishes, fails or is stopped. A
   * lease that cannot be issued falls back to `secrets`.
   */
  readonly credentials?: CredentialBroker
  /** Defaults to an empty registry; the runtime registers the user's provider. */
  readonly providers?: ProviderRegistry
  readonly providerOverrides?: Readonly<Record<string, ProviderRuntimeOverrides>>
  /** Defaults to the vendored OpenCode core. Inject a fake for tests. */
  readonly core?: CoreHostFactory
  /** Optional external execution for `callTool`. */
  readonly toolExecutor?: ToolExecutor
  /** Optional redaction hook applied to every error text the adapter emits. */
  readonly redact?: (text: string) => string
  /** Optional deterministic event id source (tests). */
  readonly eventId?: () => string
}

/** Accumulates one run's model exchange for the HX11 audit row. */
export interface ModelCallAccumulator {
  readonly prompt: string
  readonly model: string
  /** Concatenated completed assistant text, joined by blank lines. */
  response: string
  tokensIn: number
  tokensOut: number
  readonly startedAt: number
  /** Values the audit builder must redact; never persisted. */
  readonly secrets: readonly string[]
}

/** Internal run bookkeeping. */
export interface ActiveRun {
  readonly runId: string
  readonly options: HarnessStartOptions
  readonly gate: PermissionGate
  readonly context: PermissionContext
  readonly mapper: RunEventMapper
  readonly events: EventEnvelope[]
  readonly idempotent: Map<string, ToolCallResult>
  /** Accumulated for the `model_call` audit row emitted at finish (HX11). */
  readonly audit: ModelCallAccumulator
  /** Credential lease held for this run; revoked at finish (HX16). */
  leaseId?: string
  seq: number
  status: 'starting' | 'running' | 'stopped' | 'finished' | 'failed'
  finished: boolean
  failure?: H1BotError
  host?: CoreHost
  sessionId?: string
  wakeups: Set<() => void>
}
