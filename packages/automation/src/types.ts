import type { BotId, ModelRef, PermissionLevel, TaskId } from '@h1bot/contracts'

/** Where a task or workflow run executes. Every automation run needs one. */
export interface RunnerSpec {
  readonly botId: BotId
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
}

// ---------------------------------------------------------------------------
// Values and conditions
// ---------------------------------------------------------------------------

/**
 * A value reference used by conditions, branches and actions.
 * - `{ $ref: 'trigger.payload.user.id' }` reads the run scope.
 * - `{ $template: 'Hello {{trigger.payload.name}}' }` interpolates it.
 * - anything else is a literal. Plain objects are resolved recursively.
 */
export type ValueRef = unknown

export type CompareOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'matches'
  | 'exists'

export type Condition =
  | { readonly all: readonly Condition[] }
  | { readonly any: readonly Condition[] }
  | { readonly not: Condition }
  | { readonly op: CompareOp; readonly left: ValueRef; readonly right?: ValueRef }

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

export type WorkflowAction =
  | {
      readonly type: 'run_task'
      readonly goal?: string
      readonly instructions?: string
      readonly botId?: BotId
      readonly workspaceDir?: string
      readonly permissionLevel?: PermissionLevel
      readonly model?: ModelRef
      readonly templateId?: string
      readonly parameters?: Readonly<Record<string, string>>
      readonly useResultAs?: string
    }
  | {
      readonly type: 'call_tool'
      readonly tool: string
      readonly input?: ValueRef
      readonly useResultAs?: string
    }
  | {
      readonly type: 'delegate'
      readonly agentId: string
      readonly goal: string
      readonly context?: ValueRef
      readonly useResultAs?: string
    }
  | { readonly type: 'set_variable'; readonly name: string; readonly value: ValueRef }
  | { readonly type: 'emit'; readonly eventType: string; readonly payload?: ValueRef }
  | { readonly type: 'notify'; readonly channel: string; readonly message: ValueRef }
  | {
      readonly type: 'remember'
      readonly key: string
      readonly value: ValueRef
      readonly tags?: readonly string[]
      readonly scope?: 'bot' | 'workflow' | 'agent' | 'account'
    }
  | { readonly type: 'stop'; readonly reason?: string }

export interface ActionStep {
  readonly kind: 'action'
  readonly action: WorkflowAction
}

export interface BranchStep {
  readonly kind: 'branch'
  readonly condition: Condition
  readonly then: readonly WorkflowStep[]
  readonly else?: readonly WorkflowStep[]
}

export interface LoopStep {
  readonly kind: 'loop'
  readonly over: ValueRef
  readonly itemVar?: string
  readonly indexVar?: string
  readonly maxIterations?: number
  readonly body: readonly WorkflowStep[]
}

export type WorkflowStep = ActionStep | BranchStep | LoopStep

export interface WorkflowDefinition {
  readonly id: string
  readonly name: string
  readonly accountId: string
  readonly description?: string
  readonly enabled: boolean
  /** The bot/model/workspace used for the workflow's durable run task. */
  readonly runner: RunnerSpec
  /** Agent that owns `delegate` actions (required only when one is present). */
  readonly agentId?: string
  readonly variables?: Readonly<Record<string, unknown>>
  readonly maxSteps?: number
  readonly steps: readonly WorkflowStep[]
  readonly createdAt: number
  readonly updatedAt: number
}

export type WorkflowInput = Omit<WorkflowDefinition, 'id' | 'createdAt' | 'updatedAt'> & {
  readonly id?: string
  readonly createdAt?: number
  readonly updatedAt?: number
}

export interface WorkflowRunRequest {
  readonly workflowId: string
  readonly accountId?: string
  readonly input?: Readonly<Record<string, unknown>>
  /** Idempotency key: replaying the same key returns the same run. */
  readonly idempotencyKey?: string
}

export type WorkflowRunStatus = 'done' | 'failed' | 'stopped'

export interface WorkflowRunResult {
  readonly workflowId: string
  readonly taskId: TaskId
  readonly runKey: string
  readonly status: WorkflowRunStatus
  readonly steps: number
  readonly variables: Readonly<Record<string, unknown>>
  readonly output?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

/** The surface the workflow engine needs; `AutomationManager` implements it. */
export interface WorkflowRunContext {
  readonly definition: WorkflowDefinition
  readonly runKey: string
  readonly taskId: TaskId
  readonly input: Readonly<Record<string, unknown>>
  readonly variables: Record<string, unknown>
  callTool(tool: string, input: unknown): Promise<unknown>
  runTask(action: Extract<WorkflowAction, { type: 'run_task' }>): Promise<string>
  delegate(action: Extract<WorkflowAction, { type: 'delegate' }>): Promise<string>
  notify(channel: string, message: string): Promise<void>
  remember(
    key: string,
    value: unknown,
    tags: readonly string[] | undefined,
    scope: 'bot' | 'workflow' | 'agent' | 'account',
  ): Promise<void>
  emit(eventType: string, payload: unknown): void
  checkpoint(step: number, variables: Readonly<Record<string, unknown>>, output: unknown): Promise<void>
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export type TriggerKind = 'schedule' | 'webhook' | 'event' | 'manual' | 'external'

interface TriggerCommon {
  readonly id: string
  readonly name: string
  readonly accountId: string
  readonly workflowId: string
  readonly enabled: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ScheduleTrigger extends TriggerCommon {
  readonly kind: 'schedule'
  /** Five-field cron (`m h dom mon dow`), UTC only. */
  readonly cron: string
  /** Fire the most recent missed slot on the next tick. */
  readonly catchUp?: boolean
  /** Last slot already claimed, epoch ms. */
  readonly lastSlot?: number
}

export interface WebhookTrigger extends TriggerCommon {
  readonly kind: 'webhook'
  /** Path the local server mounts, e.g. `/hooks/github`. */
  readonly path: string
  /** SecretsPort name holding the HMAC key. Never the key itself. */
  readonly secretKey: string
  /** Reject signatures older than this. Default 5 minutes. */
  readonly toleranceMs?: number
}

export interface EventTrigger extends TriggerCommon {
  readonly kind: 'event'
  readonly eventTypes: readonly string[]
  readonly botId?: BotId
}

export interface ManualTrigger extends TriggerCommon {
  readonly kind: 'manual'
}

export interface ExternalTrigger extends TriggerCommon {
  readonly kind: 'external'
  readonly sourceId: string
  readonly pollIntervalMs?: number
}

export type TriggerDefinition =
  | ScheduleTrigger
  | WebhookTrigger
  | EventTrigger
  | ManualTrigger
  | ExternalTrigger

export type TriggerInput =
  | Omit<ScheduleTrigger, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'enabled'> & {
      readonly kind: 'schedule'
      readonly id?: string
      readonly enabled?: boolean
    }
  | Omit<WebhookTrigger, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'enabled'> & {
      readonly kind: 'webhook'
      readonly id?: string
      readonly enabled?: boolean
    }
  | Omit<EventTrigger, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'enabled'> & {
      readonly kind: 'event'
      readonly id?: string
      readonly enabled?: boolean
    }
  | Omit<ManualTrigger, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'enabled'> & {
      readonly kind: 'manual'
      readonly id?: string
      readonly enabled?: boolean
    }
  | Omit<ExternalTrigger, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'enabled'> & {
      readonly kind: 'external'
      readonly id?: string
      readonly enabled?: boolean
    }

export interface WebhookRequest {
  /** Raw body; signatures are computed over exactly these bytes. */
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
  /** Explicit delivery id; falls back to the signature/timestamp pair. */
  readonly deliveryId?: string
}

export interface WebhookResult {
  readonly accepted: boolean
  readonly duplicate: boolean
  readonly runKey?: string
  readonly run?: WorkflowRunResult
}

export interface ExternalEvent {
  readonly id: string
  readonly occurredAt: number
  readonly payload: Readonly<Record<string, unknown>>
}

/** Outbound polling source for X9 external triggers (inbox, calendar, file drop…). */
export interface ExternalTriggerSource {
  readonly id: string
  poll(since: number): Promise<readonly ExternalEvent[]>
}

export interface TriggerLedger {
  /** Atomically claim a dedupe key. Returns false when it was already claimed. */
  claim(key: string): Promise<boolean>
  has(key: string): Promise<boolean>
}

export interface AutomationEvent {
  readonly id: string
  readonly type: string
  readonly at: number
  readonly accountId?: string
  readonly triggerId?: string
  readonly workflowId?: string
  readonly taskId?: TaskId
  readonly payload?: unknown
}

export interface AutomationEventSink {
  emit(event: AutomationEvent): void | Promise<void>
}

export interface Notifier {
  notify(channel: string, message: string): Promise<void>
}

// ---------------------------------------------------------------------------
// Agents and delegation
// ---------------------------------------------------------------------------

export interface AgentPlanStep {
  readonly title: string
  readonly detail?: string
}

export interface AgentDefinition {
  readonly id: string
  readonly name: string
  readonly accountId: string
  readonly description?: string
  readonly goalTemplate: string
  readonly instructions?: string
  readonly runner: RunnerSpec
  readonly plan: readonly AgentPlanStep[]
  /** Tool names this agent may use; empty/absent means the manager default. */
  readonly tools?: readonly string[]
  readonly maxDelegations?: number
  readonly allowedDelegateAgentIds?: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export type AgentInput = Omit<AgentDefinition, 'id' | 'createdAt' | 'updatedAt'> & {
  readonly id?: string
  readonly createdAt?: number
  readonly updatedAt?: number
}

export interface AgentPlan {
  readonly goal: string
  readonly instructions: string
  readonly todos: readonly AgentPlanStep[]
  readonly tools: readonly string[]
}

export interface DelegationRequest {
  readonly fromAgentId: string
  readonly toAgentId: string
  readonly goal: string
  readonly context?: unknown
  readonly parentTaskId?: TaskId
  readonly depth?: number
  /** Agent ids from the root to the parent, used for cycle checks. */
  readonly ancestry?: readonly string[]
  readonly requestedPermission?: PermissionLevel
}

export type ReviewRisk = 'low' | 'medium' | 'high' | 'critical'

export interface DelegationReview {
  readonly allowed: boolean
  readonly requiresApproval: boolean
  readonly risk: ReviewRisk
  readonly reasons: readonly string[]
  readonly effectivePermission: PermissionLevel
}

export interface DelegationPolicy {
  readonly maxDepth: number
  readonly maxDelegationsPerAgent: number
  /** Deny a child that asks for more than its parent holds. */
  readonly denyPermissionEscalation: boolean
  /** Cross-bot or high-risk delegation must be approved by a human. */
  readonly requireApprovalForCrossBot: boolean
}

export const DEFAULT_DELEGATION_POLICY: DelegationPolicy = Object.freeze({
  maxDepth: 2,
  maxDelegationsPerAgent: 5,
  denyPermissionEscalation: true,
  requireApprovalForCrossBot: true,
})

// ---------------------------------------------------------------------------
// Templates and integrations
// ---------------------------------------------------------------------------

export interface TemplateParameter {
  readonly name: string
  readonly description?: string
  readonly required?: boolean
  readonly default?: string
  readonly maxLength?: number
}

export interface TaskTemplate {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly category?: string
  readonly parameters: readonly TemplateParameter[]
  readonly goal: string
  readonly instructions?: string
  readonly todos?: readonly string[]
  readonly tags?: readonly string[]
}

export interface RenderedTemplate {
  readonly goal: string
  readonly instructions?: string
  readonly todos: readonly string[]
  readonly values: Readonly<Record<string, string>>
}

export type IntegrationCategory =
  | 'communication'
  | 'developer'
  | 'productivity'
  | 'storage'
  | 'data'
  | 'custom'

export interface IntegrationTool {
  readonly name: string
  readonly description: string
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Absolute https URL with `{placeholder}` tokens filled from `values`. */
  readonly urlTemplate: string
  readonly headers?: Readonly<Record<string, string>>
  readonly bodyTemplate?: unknown
  readonly secretHeader?: string
}

export interface IntegrationDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly category: IntegrationCategory
  readonly auth: 'none' | 'api_key'
  /** SecretsPort name for `api_key` auth. Never the key itself. */
  readonly secretKey?: string
  readonly tools: readonly IntegrationTool[]
  /** Tool names exposed to workflows/MCP; defaults to every tool. */
  readonly exposedTools?: readonly string[]
}

// ---------------------------------------------------------------------------
// Memory and learned workflows
// ---------------------------------------------------------------------------

export type MemoryScope = 'bot' | 'workflow' | 'agent' | 'account'

export interface MemoryRecord {
  readonly id: string
  readonly accountId: string
  readonly scope: MemoryScope
  readonly scopeId?: string
  readonly key: string
  readonly value: unknown
  readonly tags: readonly string[]
  readonly source?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt?: number
}

export interface RememberInput {
  readonly accountId: string
  readonly scope: MemoryScope
  readonly scopeId?: string
  readonly key: string
  readonly value: unknown
  readonly tags?: readonly string[]
  readonly source?: string
  readonly ttlMs?: number
}

export interface MemoryQuery {
  readonly accountId: string
  readonly scope?: MemoryScope
  readonly scopeId?: string
  readonly key?: string
  readonly tags?: readonly string[]
  readonly text?: string
  readonly limit?: number
  readonly includeExpired?: boolean
}

export interface MemoryStore {
  put(record: MemoryRecord): Promise<void>
  get(accountId: string, scope: MemoryScope, key: string, scopeId?: string): Promise<MemoryRecord | null>
  query(query: MemoryQuery): Promise<readonly MemoryRecord[]>
  delete(accountId: string, scope: MemoryScope, key: string, scopeId?: string): Promise<boolean>
  clear(accountId: string): Promise<number>
}

export interface LearnedObservation {
  readonly accountId: string
  readonly workflow: WorkflowDefinition
  readonly outcomes: readonly {
    readonly actionType: string
    readonly tool?: string
    readonly input?: unknown
    readonly ok: boolean
  }[]
}

export interface LearnedWorkflow {
  readonly id: string
  readonly accountId: string
  readonly sourceWorkflowId: string
  readonly name: string
  readonly signature: string
  readonly successCount: number
  readonly lastRunAt: number
  readonly proposal: WorkflowDefinition
}

// ---------------------------------------------------------------------------
// Execution engine (browser, computer, APIs, MCP)
// ---------------------------------------------------------------------------

export interface ExecutionContext {
  readonly botId: BotId
  readonly taskId: TaskId
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
}

export interface ToolAdapter {
  readonly name: string
  execute(input: unknown, context: ExecutionContext, signal?: AbortSignal): Promise<unknown>
}

export interface ToolExecutionOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  /** Skip the permission gate; only for adapters the manager already gated. */
  readonly skipPermission?: boolean
}

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

export interface McpRequest {
  readonly jsonrpc: '2.0'
  readonly id?: string | number
  readonly method: string
  readonly params?: unknown
}

export interface McpErrorBody {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

export interface McpResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: McpErrorBody
}

export interface McpToolInfo {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: unknown
}

export interface McpToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly isError: boolean
}

export interface McpTransport {
  request(request: McpRequest): Promise<McpResponse>
  notify?(notification: McpRequest): Promise<void>
  close?(): Promise<void>
}

export interface HostedMcpTool {
  readonly name: string
  readonly description: string
  readonly inputSchema?: unknown
  /** Adapter name inside the execution engine. */
  readonly adapter: string
}

// ---------------------------------------------------------------------------
// Always-on scheduling and cloud runners
// ---------------------------------------------------------------------------

export interface ProactivePolicy {
  readonly id: string
  readonly accountId: string
  readonly workflowId: string
  readonly everyMs: number
  readonly enabled: boolean
  readonly startAt?: number
  readonly maxRunsPerDay: number
  /** UTC hours; the window is [startHour, endHour) and may wrap midnight. */
  readonly quietHours?: { readonly startHour: number; readonly endHour: number }
  readonly lastSlot?: number
}

export type ProactivePolicyInput = Omit<ProactivePolicy, 'id' | 'enabled' | 'lastSlot'> & {
  readonly id?: string
  readonly enabled?: boolean
}

export interface ProactiveFire {
  readonly policy: ProactivePolicy
  readonly slot: number
}

export interface CloudVmSpec {
  readonly region?: string
  readonly image?: string
  readonly cpu?: number
  readonly memoryMb?: number
  readonly ttlMs?: number
}

export type CloudVmState = 'starting' | 'running' | 'stopped' | 'destroyed' | 'failed'

export interface CloudVmInstance {
  readonly id: string
  readonly providerId: string
  readonly state: CloudVmState
  readonly endpoint?: string
  readonly createdAt: number
  readonly expiresAt?: number
}

export interface CloudTaskRequest {
  readonly goal: string
  readonly instructions?: string
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly model: ModelRef
}

export interface CloudTaskResult {
  readonly taskId?: string
  readonly state: 'done' | 'failed' | 'running'
  readonly output?: unknown
  readonly error?: string
}

export interface CloudRunnerProvider {
  readonly id: string
  readonly name?: string
  provision(spec: CloudVmSpec): Promise<CloudVmInstance>
  get(instanceId: string): Promise<CloudVmInstance | null>
  execute(instanceId: string, request: CloudTaskRequest): Promise<CloudTaskResult>
  stop(instanceId: string): Promise<void>
  destroy(instanceId: string): Promise<void>
}

export interface CloudRunRequest {
  readonly accountId: string
  readonly providerId: string
  readonly consent: boolean
  readonly spec: CloudVmSpec
  readonly task: CloudTaskRequest
  readonly destroyAfter?: boolean
}

export interface CloudRunResult {
  readonly instance: CloudVmInstance
  readonly result: CloudTaskResult
}
