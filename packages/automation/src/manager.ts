import type {
  EntitlementPort,
  EventEnvelope,
  PermissionContext,
  PermissionPort,
  RunId,
  RuntimePort,
  SecretsPort,
  ToolCall,
  TriggerEvent,
} from '@h1bot/contracts'
import { AutomationError } from './errors.js'
import {
  DurableTriggerRouter,
  type TriggerDedupeStore,
  type TriggerSignalInput,
  type TriggerSignalResult,
  type TriggerStartInput,
  type TriggerStartResult,
} from './durable-trigger-router.js'
import { requireFlag, resolveFlags, type AutomationFlags } from './flags.js'
import { AutomationGate } from './gate.js'
import {
  AgentRegistry,
  InMemoryEventBus,
  InMemoryTriggerLedger,
  NOOP_NOTIFIER,
  RecordingNotifier,
  TriggerRegistry,
  WorkflowRegistry,
  resolveDelegationPolicy,
  type RecordingNotifier as RecordingNotifierType,
} from './registry.js'
import { AgentPlanner, DelegationCounter, readDelegationContext, renderDelegationGoal, reviewDelegation } from './agents.js'
import { WorkflowEngine } from './workflow-engine.js'
import {
  ApiAdapter,
  BrowserAdapter,
  ComputerAdapter,
  ExecutionEngine,
  type BrowserDriver,
  type ComputerDriver,
  type FetchLike,
} from './execution.js'
import { IntegrationRegistry } from './integrations.js'
import { McpClient, McpServerRegistry, McpToolHost, hostedToolsFor } from './mcp.js'
import type { AutomationPersistence } from './persistence.js'
import { TemplateRegistry } from './templates.js'
import { InMemoryMemoryStore, LearnedWorkflowStore, MemoryService } from './memory.js'
import { AlwaysOnScheduler, dueScheduleSlot } from './scheduler.js'
import { CloudVmRunner } from './cloud.js'
import type {
  AgentDefinition,
  AgentInput,
  AgentPlan,
  AutomationEvent,
  AutomationEventSink,
  CloudRunRequest,
  CloudRunResult,
  CloudRunnerProvider,
  DelegationPolicy,
  DelegationRequest,
  DelegationReview,
  ExecutionContext,
  ExternalTriggerSource,
  HostedMcpTool,
  IntegrationDefinition,
  LearnedObservation,
  LearnedWorkflow,
  McpToolInfo,
  McpToolResult,
  McpTransport,
  MemoryQuery,
  MemoryRecord,
  MemoryStore,
  Notifier,
  ProactivePolicy,
  ProactivePolicyInput,
  RenderedTemplate,
  RunnerSpec,
  TaskTemplate,
  ToolAdapter,
  ToolExecutionOptions,
  TriggerDefinition,
  TriggerInput,
  TriggerKind,
  TriggerLedger,
  WebhookRequest,
  WebhookResult,
  WorkflowDefinition,
  WorkflowInput,
  WorkflowRunContext,
  WorkflowRunRequest,
  WorkflowRunResult,
} from './types.js'
import { hmacSha256Hex, interpolate, newId, sha256Hex, timingSafeEqual } from './util.js'

export interface AutomationManagerOptions {
  readonly runtime: RuntimePort
  readonly permission: PermissionPort
  readonly entitlement?: EntitlementPort
  readonly secrets?: SecretsPort
  readonly flags?: Partial<AutomationFlags>
  readonly clock?: () => number
  readonly notifier?: Notifier
  readonly eventSink?: AutomationEventSink
  readonly memoryStore?: MemoryStore
  readonly ledger?: TriggerLedger
  readonly externalSources?: readonly ExternalTriggerSource[]
  readonly browser?: BrowserDriver
  readonly computer?: ComputerDriver
  readonly fetch?: FetchLike
  readonly allowedApiHosts?: readonly string[]
  readonly cloudProviders?: readonly CloudRunnerProvider[]
  readonly delegationPolicy?: Partial<DelegationPolicy>
  readonly templates?: readonly TaskTemplate[]
  readonly integrations?: readonly IntegrationDefinition[]
  /** Write-through store; when present, definitions survive a process restart. */
  readonly persistence?: AutomationPersistence
  /**
   * Durable trigger → run mapping (HX5). When present, webhook and schedule
   * deliveries claim their key in this store before anything runs, so a
   * redelivery after a crash is a duplicate instead of a second run.
   */
  readonly dedupeStore?: TriggerDedupeStore
}

export interface TriggerRunOutcome {
  readonly triggerId: string
  readonly kind: TriggerKind
  readonly runKey?: string
  readonly run?: WorkflowRunResult
  readonly error?: { readonly code: string; readonly message: string }
}

export interface TickResult {
  readonly runs: readonly TriggerRunOutcome[]
}

interface ObservedAction {
  readonly actionType: string
  readonly tool?: string
  readonly input?: unknown
  readonly ok: boolean
}

/**
 * The paid automation manager (X1–X10): triggers → workflows → agents →
 * execution engine → durable runner → permission engine → human approval.
 *
 * Every run creates a durable task, writes a checkpoint per executed step and
 * returns a result object; engine-level failures are returned as `failed` so a
 * trigger cannot crash the caller's loop. Authorisation and validation errors
 * are thrown.
 */
export class AutomationManager {
  readonly workflows: WorkflowRegistry
  readonly triggers: TriggerRegistry
  readonly agents: AgentRegistry
  readonly templates: TemplateRegistry
  readonly integrations: IntegrationRegistry
  readonly execution: ExecutionEngine
  readonly mcpServers = new McpServerRegistry()
  readonly memory: MemoryService
  readonly learned: LearnedWorkflowStore
  readonly alwaysOn: AlwaysOnScheduler
  readonly cloud: CloudVmRunner
  readonly gate: AutomationGate
  readonly flags: AutomationFlags
  readonly delegationPolicy: DelegationPolicy
  readonly events: AutomationEventSink
  readonly notifier: Notifier
  /** Convenience type for callers that want the recording double. */
  readonly recordingNotifier?: RecordingNotifierType

  private readonly runtime: RuntimePort
  private readonly permission: PermissionPort
  private readonly secrets: SecretsPort | undefined
  private readonly clock: () => number
  private readonly planner = new AgentPlanner()
  private readonly engine = new WorkflowEngine()
  private readonly delegationCounter = new DelegationCounter()
  private readonly externalSources = new Map<string, ExternalTriggerSource>()
  /** Tasks this manager created; their events must never re-enter `handleEvent`. */
  private readonly ownedTasks = new Set<string>()
  private readonly triggerRouter: DurableTriggerRouter | undefined

  constructor(options: AutomationManagerOptions) {
    this.runtime = options.runtime
    this.permission = options.permission
    this.secrets = options.secrets
    this.clock = options.clock ?? Date.now
    this.flags = resolveFlags(options.flags)
    this.gate = new AutomationGate(options.entitlement, this.clock)
    this.delegationPolicy = resolveDelegationPolicy(options.delegationPolicy)

    this.workflows = new WorkflowRegistry({ now: this.clock, ...(options.persistence === undefined ? {} : { persistence: options.persistence }) })
    this.triggers = new TriggerRegistry({ now: this.clock, ...(options.persistence === undefined ? {} : { persistence: options.persistence }) })
    this.agents = new AgentRegistry({ now: this.clock })
    this.templates = new TemplateRegistry(
      options.templates ?? [],
      options.persistence === undefined ? {} : { persistence: options.persistence },
    )
    this.integrations = new IntegrationRegistry(options.integrations ?? [])

    if (options.persistence !== undefined) {
      this.workflows.hydrate(options.persistence.loadWorkflows())
      this.triggers.hydrate(options.persistence.loadTriggers())
      this.templates.hydrate(options.persistence.loadTemplates())
    }

    const ledger = options.ledger ?? new InMemoryTriggerLedger()
    this.ledger = ledger
    this.events = options.eventSink ?? new InMemoryEventBus()
    this.notifier = options.notifier ?? NOOP_NOTIFIER
    if (options.notifier instanceof RecordingNotifier) this.recordingNotifier = options.notifier

    this.memory = new MemoryService({
      store: options.memoryStore ?? new InMemoryMemoryStore({ now: this.clock }),
      flags: this.flags,
      now: this.clock,
    })
    this.learned = new LearnedWorkflowStore({ flags: this.flags, now: this.clock })
    this.alwaysOn = new AlwaysOnScheduler({ ledger, flags: this.flags, now: this.clock })

    this.execution = new ExecutionEngine({ permission: options.permission })
    if (options.browser !== undefined) {
      this.execution.register(new BrowserAdapter({ driver: options.browser }))
    }
    if (options.computer !== undefined) {
      this.execution.register(new ComputerAdapter(options.computer))
    }
    this.execution.register(
      new ApiAdapter({
        integrations: this.integrations,
        ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.allowedApiHosts === undefined ? {} : { allowedHosts: options.allowedApiHosts }),
      }),
    )

    for (const source of options.externalSources ?? []) this.externalSources.set(source.id, source)

    this.cloud = new CloudVmRunner({ flags: this.flags, gate: this.gate })
    for (const provider of options.cloudProviders ?? []) this.cloud.register(provider)

    this.triggerRouter =
      options.dedupeStore === undefined
        ? undefined
        : new DurableTriggerRouter({
            store: options.dedupeStore,
            runner: {
              startRun: (input) => this.startTriggeredRun(input),
              signalRun: (input) => this.signalTriggeredRun(input),
            },
            now: this.clock,
          })
  }

  // -------------------------------------------------------------------------
  // Workflows (X2/X5)
  // -------------------------------------------------------------------------

  registerWorkflow(input: WorkflowInput): WorkflowDefinition {
    return this.workflows.register(input)
  }

  async listWorkflows(accountId: string): Promise<WorkflowDefinition[]> {
    await this.gate.requireAutomation(accountId)
    return this.workflows.list(accountId)
  }

  async runWorkflow(request: WorkflowRunRequest): Promise<WorkflowRunResult> {
    const definition = this.workflows.get(request.workflowId)
    const accountId = request.accountId ?? definition.accountId
    if (accountId !== definition.accountId) {
      throw new AutomationError('invalid_definition', 'Workflow belongs to a different account')
    }
    if (!definition.enabled) {
      throw new AutomationError('workflow_disabled', `Workflow ${definition.id} is disabled`)
    }
    await this.gate.requireRun(accountId)

    const runKey = request.idempotencyKey ?? newId('run')
    const input = request.input ?? {}
    const task = await this.runtime.createTask({
      botId: definition.runner.botId,
      goal: `Workflow: ${definition.name}`,
      workspaceDir: definition.runner.workspaceDir,
      permissionLevel: definition.runner.permissionLevel,
      model: definition.runner.model,
      idempotencyKey: `workflow:${definition.id}:${runKey}`,
    })
    this.ownedTasks.add(task.id)

    if (task.state !== 'queued') {
      const status = task.state === 'done' ? 'done' : task.state === 'failed' ? 'failed' : 'stopped'
      return {
        workflowId: definition.id,
        taskId: task.id,
        runKey,
        status,
        steps: 0,
        variables: {},
        ...(status === 'done'
          ? {}
          : { error: { code: 'idempotent_replay', message: `Run already exists in state ${task.state}` } }),
      }
    }
    await this.runtime.transition(task.id, 'running')
    this.emitEvent('automation.workflow.started', {
      accountId,
      workflowId: definition.id,
      taskId: task.id,
      payload: { runKey },
    })

    const observed: ObservedAction[] = []
    const result = await this.engine.run(
      this.createWorkflowContext(definition, task.id, runKey, input, accountId, observed),
    )

    try {
      if (result.status === 'failed') {
        await this.runtime.transition(task.id, 'failed')
      } else {
        await this.runtime.transition(task.id, 'done')
      }
    } catch {
      // The task may already have been moved by the runner; the workflow result
      // still reflects what the interpreter did.
    }

    this.emitEvent(result.status === 'failed' ? 'automation.workflow.failed' : 'automation.workflow.done', {
      accountId,
      workflowId: definition.id,
      taskId: task.id,
      payload: { runKey, status: result.status, steps: result.steps },
    })

    if (this.flags.learnedWorkflows) {
      try {
        await this.learned.observe({
          accountId,
          workflow: definition,
          outcomes: observed,
        })
      } catch {
        // Learning must never fail a run.
      }
    }
    this.delegationCounter.reset()
    return result
  }

  private createWorkflowContext(
    definition: WorkflowDefinition,
    taskId: string,
    runKey: string,
    input: Readonly<Record<string, unknown>>,
    accountId: string,
    observed: ObservedAction[],
  ): WorkflowRunContext {
    const variables: Record<string, unknown> = { ...definition.variables }
    let taskCounter = 0
    const scope = (): Record<string, unknown> => ({ trigger: input, input, variables })
    return {
      definition,
      runKey,
      taskId,
      input,
      variables,
      callTool: async (tool, toolInput) => {
        try {
          const output = await this.runTool(
            { name: tool, input: toolInput },
            {
              botId: definition.runner.botId,
              taskId,
              workspaceDir: definition.runner.workspaceDir,
              permissionLevel: definition.runner.permissionLevel,
            },
          )
          observed.push({ actionType: 'call_tool', tool, input: toolInput, ok: true })
          return output
        } catch (error) {
          observed.push({ actionType: 'call_tool', tool, input: toolInput, ok: false })
          throw error
        }
      },
      runTask: async (action) => {
        taskCounter += 1
        const rendered =
          action.templateId === undefined
            ? undefined
            : this.templates.render(action.templateId, action.parameters ?? {})
        const goal = interpolate(action.goal ?? rendered?.goal ?? '', scope())
        if (goal.trim() === '') {
          throw new AutomationError('invalid_definition', 'run_task needs a goal or a template')
        }
        const todoList = rendered?.todos ?? []
        const instructions = [
          action.instructions === undefined ? undefined : interpolate(action.instructions, scope()),
          rendered?.instructions === undefined ? undefined : rendered.instructions,
          todoList.length === 0 ? undefined : `Checklist:\n${todoList.map((todo, index) => `${index + 1}. ${todo}`).join('\n')}`,
        ]
          .filter((line): line is string => line !== undefined)
          .join('\n')
        const runner = this.resolveRunner(definition.runner, action)
        const child = await this.runtime.createTask({
          botId: runner.botId,
          goal,
          workspaceDir: runner.workspaceDir,
          permissionLevel: runner.permissionLevel,
          model: runner.model,
          ...(instructions === '' ? {} : { instructions }),
          idempotencyKey: `workflow:${definition.id}:${runKey}:task:${taskCounter}`,
        })
        this.ownedTasks.add(child.id)
        observed.push({ actionType: 'run_task', ok: true, input: { goal } })
        return child.id
      },
      delegate: async (action) => {
        if (definition.agentId === undefined) {
          throw new AutomationError('invalid_definition', 'Delegation needs a workflow agentId')
        }
        const context = scope()
        const result = await this.delegate({
          fromAgentId: definition.agentId,
          toAgentId: action.agentId,
          goal: renderDelegationGoal(action.goal, context),
          context,
          parentTaskId: taskId,
          depth: 1,
          ancestry: [definition.agentId],
        })
        observed.push({ actionType: 'delegate', ok: true, input: { toAgentId: action.agentId } })
        return result.taskId
      },
      notify: async (channel, message) => {
        await this.notifier.notify(channel, message)
        observed.push({ actionType: 'notify', ok: true })
      },
      remember: async (key, value, tags, memoryScope) => {
        const scopeId =
          memoryScope === 'workflow'
            ? definition.id
            : memoryScope === 'bot'
              ? definition.runner.botId
              : memoryScope === 'agent'
                ? definition.agentId
                : undefined
        await this.memory.remember({
          accountId,
          scope: memoryScope,
          ...(scopeId === undefined ? {} : { scopeId }),
          key,
          value,
          ...(tags === undefined ? {} : { tags }),
          source: `workflow:${definition.id}`,
        })
        observed.push({ actionType: 'remember', ok: true })
      },
      emit: (eventType, payload) => {
        this.emitEvent(eventType, { accountId, workflowId: definition.id, taskId, payload })
      },
      checkpoint: async (step, currentVariables, output) => {
        await this.runtime.checkpoint(taskId, {
          label: `workflow:${definition.id}:step`,
          state: { runKey, step, variables: { ...currentVariables }, output },
        })
      },
    }
  }

  private resolveRunner(base: RunnerSpec, overrides: {
    readonly botId?: string
    readonly workspaceDir?: string
    readonly permissionLevel?: RunnerSpec['permissionLevel']
    readonly model?: RunnerSpec['model']
  }): RunnerSpec {
    return {
      botId: overrides.botId ?? base.botId,
      workspaceDir: overrides.workspaceDir ?? base.workspaceDir,
      permissionLevel: overrides.permissionLevel ?? base.permissionLevel,
      model: overrides.model ?? base.model,
    }
  }

  // -------------------------------------------------------------------------
  // Triggers (X1/X9)
  // -------------------------------------------------------------------------

  registerTrigger(input: TriggerInput): TriggerDefinition {
    const trigger = this.triggers.register(input)
    if (!this.workflows.find(trigger.workflowId)) {
      this.triggers.remove(trigger.id)
      throw new AutomationError('not_found', `Trigger references unknown workflow ${trigger.workflowId}`)
    }
    return trigger
  }

  async listTriggers(accountId: string): Promise<TriggerDefinition[]> {
    await this.gate.requireAutomation(accountId)
    return this.triggers.list(accountId)
  }

  registerExternalSource(source: ExternalTriggerSource): void {
    if (this.externalSources.has(source.id)) {
      throw new AutomationError('already_exists', `External source ${source.id} is already registered`)
    }
    this.externalSources.set(source.id, source)
  }

  async fireManualTrigger(
    triggerId: string,
    payload: Readonly<Record<string, unknown>> = {},
    idempotencyKey?: string,
  ): Promise<WorkflowRunResult> {
    const trigger = this.triggers.get(triggerId)
    if (trigger.kind !== 'manual') {
      throw new AutomationError('invalid_definition', `Trigger ${triggerId} is not a manual trigger`)
    }
    if (!trigger.enabled) throw new AutomationError('trigger_disabled', `Trigger ${triggerId} is disabled`)
    await this.gate.requireRun(trigger.accountId)
    const runKey = idempotencyKey ?? newId('manual')
    const run = await this.runWorkflow({
      workflowId: trigger.workflowId,
      accountId: trigger.accountId,
      input: { kind: 'manual', triggerId: trigger.id, payload },
      idempotencyKey: `trigger:${trigger.id}:${runKey}`,
    })
    this.emitEvent('automation.trigger.fired', {
      accountId: trigger.accountId,
      triggerId: trigger.id,
      workflowId: trigger.workflowId,
      taskId: run.taskId,
      payload: { kind: 'manual', runKey },
    })
    return run
  }

  async handleWebhook(triggerId: string, request: WebhookRequest): Promise<WebhookResult> {
    const trigger = this.triggers.get(triggerId)
    if (trigger.kind !== 'webhook') {
      throw new AutomationError('invalid_definition', `Trigger ${triggerId} is not a webhook trigger`)
    }
    if (!trigger.enabled) throw new AutomationError('trigger_disabled', `Trigger ${triggerId} is disabled`)
    if (!this.secrets) {
      throw new AutomationError('webhook_signature_invalid', 'No secret store is configured for webhooks')
    }
    const secret = await this.secrets.get(trigger.secretKey)
    if (secret === null || secret === '') {
      throw new AutomationError('webhook_signature_invalid', 'The webhook secret is not configured')
    }
    const signatureRaw = header(request.headers, 'x-h1bot-signature') ?? header(request.headers, 'x-hub-signature-256')
    const timestampRaw = header(request.headers, 'x-h1bot-timestamp')
    if (signatureRaw === undefined || timestampRaw === undefined) {
      throw new AutomationError('webhook_signature_invalid', 'Webhook signature or timestamp header is missing')
    }
    const signature = signatureRaw.replace(/^sha256=/i, '').trim()
    const numeric = Number(timestampRaw)
    if (!Number.isFinite(numeric) || numeric <= 0) {
      throw new AutomationError('webhook_timestamp_invalid', 'Webhook timestamp is invalid')
    }
    const timestamp = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric
    const tolerance = trigger.toleranceMs ?? 5 * 60_000
    if (Math.abs(this.clock() - timestamp) > tolerance) {
      throw new AutomationError('webhook_timestamp_invalid', 'Webhook timestamp is outside the tolerance window')
    }
    const expected = await hmacSha256Hex(secret, `${timestampRaw}.${request.body}`)
    if (!timingSafeEqual(signature, expected)) {
      throw new AutomationError('webhook_signature_invalid', 'Webhook signature does not match')
    }
    await this.gate.requireRun(trigger.accountId)

    const deliveryId =
      request.deliveryId ?? header(request.headers, 'x-h1bot-delivery') ?? `${timestamp}:${signature.slice(0, 32)}`
    const parsed = parseBody(request.body)

    if (this.triggerRouter !== undefined) {
      // HX5: the durable dedupe row is claimed before the run starts, so a
      // redelivery is a duplicate even if the process died mid-run.
      const outcome = await this.triggerRouter.signal({
        source: 'webhook',
        eventId: deliveryId,
        occurredAt: this.clock(),
        accountId: trigger.accountId,
        workflowId: trigger.workflowId,
        payload: parsed,
        dedupeKey: `webhook:${trigger.id}:${deliveryId}`,
      })
      if (outcome.kind === 'duplicate') return { accepted: false, duplicate: true }
      if (outcome.kind === 'rejected') {
        throw new AutomationError('workflow_failed', outcome.reason)
      }
      return { accepted: true, duplicate: false, runKey: outcome.runId }
    }

    const claimed = await this.claimDelivery(`webhook:${trigger.id}:${deliveryId}`)
    if (!claimed) return { accepted: false, duplicate: true }

    const run = await this.runWorkflow({
      workflowId: trigger.workflowId,
      accountId: trigger.accountId,
      input: { kind: 'webhook', triggerId: trigger.id, deliveryId, payload: parsed },
      idempotencyKey: `webhook:${trigger.id}:${deliveryId}`,
    })
    this.emitEvent('automation.trigger.fired', {
      accountId: trigger.accountId,
      triggerId: trigger.id,
      workflowId: trigger.workflowId,
      taskId: run.taskId,
      payload: { kind: 'webhook', deliveryId },
    })
    return { accepted: true, duplicate: false, runKey: run.runKey, run }
  }

  async handleEvent(event: EventEnvelope): Promise<readonly TriggerRunOutcome[]> {
    // Loop protection: a run's own task events must never retrigger a run.
    // The in-memory set covers the current process; the idempotency-key prefix
    // covers tasks created before a restart.
    if (await this.isOwnedTask(event.taskId)) return []
    const outcomes: TriggerRunOutcome[] = []
    for (const trigger of this.triggers.list()) {
      if (trigger.kind !== 'event' || !trigger.enabled) continue
      if (trigger.botId !== undefined && trigger.botId !== event.botId) continue
      if (!trigger.eventTypes.includes(event.type)) continue
      const outcome = await this.runTrigger(trigger, {
        kind: 'event',
        eventId: event.id,
        eventType: event.type,
        botId: event.botId,
        taskId: event.taskId,
        payload: event.payload,
      })
      outcomes.push(outcome)
    }
    return outcomes
  }

  // -------------------------------------------------------------------------
  // Scheduling (X1/X9/M2)
  // -------------------------------------------------------------------------

  async tick(now: number = this.clock()): Promise<TickResult> {
    const runs: TriggerRunOutcome[] = []
    for (const trigger of this.triggers.list()) {
      if (!trigger.enabled) continue
      if (trigger.kind === 'schedule') {
        const slot = dueScheduleSlot(trigger, now)
        if (slot === null) continue
        try {
          await this.gate.requireRun(trigger.accountId)
        } catch (error) {
          runs.push(this.outcomeForError(trigger, error))
          continue
        }
        this.triggers.markScheduleFired(trigger.id, slot)
        if (this.triggerRouter !== undefined) {
          const outcome = await this.triggerRouter.signal({
            source: 'schedule',
            eventId: String(slot),
            occurredAt: this.clock(),
            accountId: trigger.accountId,
            workflowId: trigger.workflowId,
            dedupeKey: `schedule:${trigger.id}:${slot}`,
          })
          if (outcome.kind === 'rejected') {
            runs.push(this.outcomeForError(trigger, new AutomationError('workflow_failed', outcome.reason)))
          } else if (outcome.kind !== 'duplicate') {
            runs.push({ triggerId: trigger.id, kind: 'schedule', runKey: outcome.runId })
          }
          continue
        }
        const claimed = await this.claimDelivery(`schedule:${trigger.id}:${slot}`)
        if (!claimed) continue
        const outcome = await this.runTrigger(trigger, {
          kind: 'schedule',
          triggerId: trigger.id,
          slot: new Date(slot).toISOString(),
        })
        runs.push(outcome)
        continue
      }
      if (trigger.kind === 'external') {
        const source = this.externalSources.get(trigger.sourceId)
        if (!source) {
          runs.push(this.outcomeForError(trigger, new AutomationError('not_found', `Unknown external source ${trigger.sourceId}`)))
          continue
        }
        const since = this.triggers.externalSince(trigger.id)
        if (since !== 0 && now - since < (trigger.pollIntervalMs ?? 60_000)) continue
        try {
          await this.gate.requireRun(trigger.accountId)
        } catch (error) {
          runs.push(this.outcomeForError(trigger, error))
          continue
        }
        let events: readonly { id: string; occurredAt: number; payload: Record<string, unknown> }[] = []
        try {
          events = await source.poll(since === 0 ? now - (trigger.pollIntervalMs ?? 60_000) : since)
        } catch {
          runs.push(this.outcomeForError(trigger, new AutomationError('tool_failed', 'External trigger source failed')))
          continue
        }
        for (const event of events) {
          if (event.occurredAt <= since) continue
          if (!(await this.claimDelivery(`external:${trigger.id}:${event.id}`))) continue
          runs.push(await this.runTrigger(trigger, {
            kind: 'external',
            triggerId: trigger.id,
            eventId: event.id,
            payload: event.payload,
          }))
        }
        this.triggers.markExternalPolled(trigger.id, now)
      }
    }
    if (this.flags.alwaysOn) {
      for (const fire of await this.alwaysOn.tick(now)) {
        try {
          const run = await this.runWorkflow({
            workflowId: fire.policy.workflowId,
            accountId: fire.policy.accountId,
            input: { kind: 'proactive', policyId: fire.policy.id, slot: new Date(fire.slot).toISOString() },
            idempotencyKey: `proactive:${fire.policy.id}:${fire.slot}`,
          })
          runs.push({ triggerId: fire.policy.id, kind: 'manual', runKey: run.runKey, run })
        } catch (error) {
          runs.push(this.outcomeForError(
            {
              id: fire.policy.id,
              kind: 'manual',
              accountId: fire.policy.accountId,
              workflowId: fire.policy.workflowId,
              enabled: true,
              name: fire.policy.id,
              createdAt: 0,
              updatedAt: 0,
            },
            error,
          ))
        }
      }
    }
    return { runs }
  }

  registerProactivePolicy(input: ProactivePolicyInput): ProactivePolicy {
    requireFlag(this.flags, 'alwaysOn')
    const policy = this.alwaysOn.register(input)
    if (!this.workflows.find(policy.workflowId)) {
      this.alwaysOn.remove(policy.id)
      throw new AutomationError('not_found', `Policy references unknown workflow ${policy.workflowId}`)
    }
    return policy
  }

  startAlwaysOn(options: {
    readonly onError?: (error: unknown) => void
    readonly intervalMs?: number
  } = {}): void {
    requireFlag(this.flags, 'alwaysOn')
    this.alwaysOn.start({
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
      ...(options.onError === undefined ? {} : { onError: options.onError }),
      onFire: async (fire) => {
        await this.gate.requireRun(fire.policy.accountId)
        await this.runWorkflow({
          workflowId: fire.policy.workflowId,
          accountId: fire.policy.accountId,
          input: { kind: 'proactive', policyId: fire.policy.id, slot: new Date(fire.slot).toISOString() },
          idempotencyKey: `proactive:${fire.policy.id}:${fire.slot}`,
        })
      },
    })
  }

  stopAlwaysOn(): void {
    this.alwaysOn.stop()
  }

  // -------------------------------------------------------------------------
  // Agents and delegation (X3/P16)
  // -------------------------------------------------------------------------

  registerAgent(input: AgentInput): AgentDefinition {
    return this.agents.register(input)
  }

  listAgents(accountId?: string): AgentDefinition[] {
    return this.agents.list(accountId)
  }

  async planAgent(agentId: string, input: Readonly<Record<string, unknown>> = {}): Promise<AgentPlan> {
    const agent = this.agents.get(agentId)
    await this.gate.requireAutomation(agent.accountId)
    return this.planner.plan(agent, input)
  }

  async runAgent(
    agentId: string,
    input: Readonly<Record<string, unknown>> = {},
    options: { readonly idempotencyKey?: string } = {},
  ): Promise<{ readonly taskId: string; readonly plan: AgentPlan }> {
    const agent = this.agents.get(agentId)
    await this.gate.requireRun(agent.accountId)
    const plan = this.planner.plan(agent, input)
    const task = await this.runtime.createTask({
      botId: agent.runner.botId,
      goal: plan.goal,
      workspaceDir: agent.runner.workspaceDir,
      permissionLevel: agent.runner.permissionLevel,
      model: agent.runner.model,
      instructions: plan.instructions,
      ...(options.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: `agent:${agent.id}:${options.idempotencyKey}` }),
    })
    this.ownedTasks.add(task.id)
    await this.runtime.checkpoint(task.id, {
      label: `agent:${agent.id}:plan`,
      state: { goal: plan.goal, todos: plan.todos, tools: plan.tools },
    })
    if (task.state === 'queued') await this.runtime.transition(task.id, 'running')
    return { taskId: task.id, plan }
  }

  reviewDelegationRequest(request: DelegationRequest): DelegationReview {
    const parent = this.agents.get(request.fromAgentId)
    const target = this.agents.get(request.toAgentId)
    return reviewDelegation({
      parent,
      target,
      request,
      policy: this.delegationPolicy,
      delegationsSoFar: this.delegationCounter.count(parent.id, request.parentTaskId),
    })
  }

  async delegate(request: DelegationRequest): Promise<{ readonly taskId: string; readonly review: DelegationReview }> {
    requireFlag(this.flags, 'delegation')
    const parent = this.agents.get(request.fromAgentId)
    const target = this.agents.get(request.toAgentId)
    await this.gate.requireRun(parent.accountId)
    const review = reviewDelegation({
      parent,
      target,
      request,
      policy: this.delegationPolicy,
      delegationsSoFar: this.delegationCounter.count(parent.id, request.parentTaskId),
    })
    this.emitEvent('automation.delegation.reviewed', {
      accountId: parent.accountId,
      payload: {
        fromAgentId: parent.id,
        toAgentId: target.id,
        allowed: review.allowed,
        requiresApproval: review.requiresApproval,
        risk: review.risk,
        reasons: review.reasons,
      },
    })
    if (!review.allowed) {
      throw new AutomationError('delegation_denied', 'Delegation was denied by the safety review', {
        reasons: review.reasons,
      })
    }
    if (review.requiresApproval) {
      if (request.parentTaskId === undefined) {
        throw new AutomationError(
          'delegation_approval_required',
          'This delegation needs human approval, so it must name the parent task',
          { reasons: review.reasons },
        )
      }
      const context: PermissionContext = {
        botId: parent.runner.botId,
        taskId: request.parentTaskId,
        workspaceDir: parent.runner.workspaceDir,
        level: parent.runner.permissionLevel,
      }
      const approval = await this.permission.requestApproval(
        context,
        {
          name: 'delegate',
          input: { toAgentId: target.id, goal: request.goal, risk: review.risk },
        },
        `Delegating to ${target.name} needs approval (${review.reasons.join(', ')})`,
      )
      if (approval.outcome !== 'approved') {
        throw new AutomationError('delegation_denied', 'A human rejected the delegation', {
          reasons: review.reasons,
        })
      }
    }

    const goal = renderDelegationGoal(request.goal, readDelegationContext(request))
    const digest = await sha256Hex(
      `${request.parentTaskId ?? 'root'}\u0000${target.id}\u0000${goal}`,
    )
    const child = await this.runtime.createTask({
      botId: target.runner.botId,
      goal,
      workspaceDir: target.runner.workspaceDir,
      permissionLevel: review.effectivePermission,
      model: target.runner.model,
      ...(request.parentTaskId === undefined ? {} : { parentId: request.parentTaskId }),
      idempotencyKey: `delegation:${digest}`,
    })
    this.ownedTasks.add(child.id)
    this.delegationCounter.increment(parent.id, request.parentTaskId)
    this.emitEvent('automation.delegation.created', {
      accountId: parent.accountId,
      taskId: child.id,
      payload: { fromAgentId: parent.id, toAgentId: target.id, risk: review.risk },
    })
    return { taskId: child.id, review }
  }

  // -------------------------------------------------------------------------
  // Execution engine, MCP and integrations (X4/X7)
  // -------------------------------------------------------------------------

  registerToolAdapter(adapter: ToolAdapter): void {
    this.execution.register(adapter)
  }

  async executeTool(request: {
    readonly accountId: string
    readonly call: ToolCall
    readonly context: ExecutionContext
    readonly options?: ToolExecutionOptions
  }): Promise<unknown> {
    await this.gate.requireAutomation(request.accountId)
    return this.runTool(request.call, request.context, request.options)
  }

  private runTool(call: ToolCall, context: ExecutionContext, options: ToolExecutionOptions = {}): Promise<unknown> {
    return this.execution.execute(call, context, options)
  }

  async addMcpServer(options: {
    readonly accountId: string
    readonly id: string
    readonly transport: McpTransport
  }): Promise<readonly McpToolInfo[]> {
    await this.gate.requireIntegrations(options.accountId)
    const client = new McpClient({ serverId: options.id, transport: options.transport })
    const tools = await this.mcpServers.add({ id: options.id, client })
    const adapters = this.mcpServers.adapters()
    for (const adapter of adapters) {
      if (this.execution.has(adapter.name)) {
        throw new AutomationError('already_exists', `MCP tool ${adapter.name} is already registered`)
      }
    }
    // Register only adapters from this server that are not registered yet.
    const existing = new Set(this.execution.names())
    for (const adapter of adapters) {
      if (adapter.name.startsWith(`mcp:${options.id}/`) && !existing.has(adapter.name)) {
        this.execution.register(adapter)
      }
    }
    return tools
  }

  async listMcpServers(accountId: string): Promise<ReturnType<McpServerRegistry['list']>> {
    await this.gate.requireIntegrations(accountId)
    return this.mcpServers.list()
  }

  async callMcpTool(
    accountId: string,
    serverId: string,
    toolName: string,
    args: unknown,
  ): Promise<McpToolResult> {
    await this.gate.requireAutomation(accountId)
    return this.mcpServers.call(serverId, toolName, args)
  }

  async createMcpHost(options: {
    readonly accountId: string
    readonly context: ExecutionContext
    readonly serverName?: string
    readonly tools?: readonly HostedMcpTool[]
  }): Promise<McpToolHost> {
    await this.gate.requireAutomation(options.accountId)
    return new McpToolHost({
      serverName: options.serverName ?? 'h1bot-automation',
      tools: options.tools ?? hostedToolsFor(this.execution),
      engine: this.execution,
      context: options.context,
    })
  }

  async listIntegrations(accountId: string): Promise<IntegrationDefinition[]> {
    const entitlement = await this.gate.requireIntegrations(accountId)
    return this.integrations.availableFor(entitlement, this.clock())
  }

  registerIntegration(integration: IntegrationDefinition): IntegrationDefinition {
    return this.integrations.register(integration)
  }

  // -------------------------------------------------------------------------
  // Templates (X8)
  // -------------------------------------------------------------------------

  listTemplates(category?: string): TaskTemplate[] {
    return this.templates.list(category)
  }

  registerTemplate(template: TaskTemplate): TaskTemplate {
    return this.templates.register(template)
  }

  removeTemplate(id: string): boolean {
    return this.templates.remove(id)
  }

  renderTemplate(id: string, values: Readonly<Record<string, string>> = {}): RenderedTemplate {
    return this.templates.render(id, values)
  }

  // -------------------------------------------------------------------------
  // Memory (M1)
  // -------------------------------------------------------------------------

  async remember(input: Parameters<MemoryService['remember']>[0]): Promise<MemoryRecord> {
    await this.gate.requireAutomation(input.accountId)
    return this.memory.remember(input)
  }

  async recall(query: MemoryQuery): Promise<readonly MemoryRecord[]> {
    await this.gate.requireAutomation(query.accountId)
    return this.memory.recall(query)
  }

  async forget(accountId: string, scope: MemoryRecord['scope'], key: string, scopeId?: string): Promise<boolean> {
    await this.gate.requireAutomation(accountId)
    return this.memory.forget(accountId, scope, key, scopeId)
  }

  async observeLearnedWorkflow(observation: LearnedObservation): Promise<LearnedWorkflow | null> {
    await this.gate.requireAutomation(observation.accountId)
    return this.learned.observe(observation)
  }

  async listLearnedWorkflows(accountId: string): Promise<LearnedWorkflow[]> {
    await this.gate.requireAutomation(accountId)
    return this.learned.list(accountId)
  }

  // -------------------------------------------------------------------------
  // Cloud runner (M3)
  // -------------------------------------------------------------------------

  registerCloudProvider(provider: CloudRunnerProvider): void {
    this.cloud.register(provider)
  }

  async runOnCloud(request: CloudRunRequest): Promise<CloudRunResult> {
    return this.cloud.run(request)
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private async runTrigger(
    trigger: TriggerDefinition,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<TriggerRunOutcome> {
    try {
      const run = await this.runWorkflow({
        workflowId: trigger.workflowId,
        accountId: trigger.accountId,
        input: payload,
        idempotencyKey: `trigger:${trigger.id}:${newId('fire')}`,
      })
      this.emitEvent('automation.trigger.fired', {
        accountId: trigger.accountId,
        triggerId: trigger.id,
        workflowId: trigger.workflowId,
        taskId: run.taskId,
        payload: { kind: trigger.kind },
      })
      return { triggerId: trigger.id, kind: trigger.kind, runKey: run.runKey, run }
    } catch (error) {
      return this.outcomeForError(trigger, error)
    }
  }

  private outcomeForError(trigger: TriggerDefinition, error: unknown): TriggerRunOutcome {
    const code = error instanceof AutomationError ? error.code : 'workflow_failed'
    const message = error instanceof Error ? error.message : 'Automation trigger failed'
    this.emitEvent('automation.trigger.skipped', {
      accountId: trigger.accountId,
      triggerId: trigger.id,
      workflowId: trigger.workflowId,
      payload: { code },
    })
    return { triggerId: trigger.id, kind: trigger.kind, error: { code, message } }
  }

  private async claimDelivery(key: string): Promise<boolean> {
    return this.ledger.claim(key)
  }

  /**
   * HX5: start a durable run for a deduped trigger event. The workflow and
   * account come from the event, so a redelivery that loses its trigger still
   * resolves the same definition.
   */
  private async startTriggeredRun(input: TriggerStartInput): Promise<TriggerStartResult> {
    const event: TriggerEvent = input.event
    const trigger = this.triggerForEvent(event)
    if (trigger === undefined) {
      return { kind: 'rejected', reason: 'no trigger matches this event' }
    }
    const run = await this.runWorkflow({
      workflowId: trigger.workflowId,
      accountId: trigger.accountId,
      input: {
        kind: event.source,
        triggerId: trigger.id,
        eventId: event.eventId,
        payload: event.payload,
      },
      idempotencyKey: `trigger:${trigger.id}:${event.eventId}`,
    })
    this.emitEvent('automation.trigger.fired', {
      accountId: trigger.accountId,
      triggerId: trigger.id,
      workflowId: trigger.workflowId,
      taskId: run.taskId,
      payload: { kind: event.source, eventId: event.eventId },
    })
    return { kind: 'started', taskId: run.taskId, runId: run.runKey as RunId }
  }

  /**
   * HX5: signal an existing task. The runtime's durable unit is the task, so
   * the event is appended to its history and the task id doubles as the run
   * reference in the dedupe row until the runtime exposes per-run ids.
   */
  private async signalTriggeredRun(input: TriggerSignalInput): Promise<TriggerSignalResult> {
    const { taskId, event } = input
    const task = await this.runtime.getTask(taskId)
    if (task === null) {
      return { kind: 'rejected', reason: 'the target task does not exist' }
    }
    await this.runtime.appendEvent(taskId, 'trigger.signal', {
      source: event.source,
      eventId: event.eventId,
      payload: event.payload,
    })
    return { kind: 'signaled', runId: taskId as unknown as RunId }
  }

  private triggerForEvent(event: TriggerEvent): TriggerDefinition | undefined {
    return this.triggers
      .list()
      .find(
        (candidate) =>
          candidate.enabled &&
          candidate.workflowId === event.workflowId &&
          (event.accountId === undefined || candidate.accountId === event.accountId),
      )
  }

  private async isOwnedTask(taskId: string): Promise<boolean> {
    if (this.ownedTasks.has(taskId)) return true
    const task = await this.runtime.getTask(taskId)
    const key = (task as { readonly idempotencyKey?: unknown } | null)?.idempotencyKey
    return typeof key === 'string' && /^(?:workflow|agent|delegation):/.test(key)
  }

  private readonly ledger: TriggerLedger

  private emitEvent(type: string, fields: Omit<AutomationEvent, 'id' | 'type' | 'at'>): void {
    const event: AutomationEvent = { id: newId('evt'), type, at: this.clock(), ...fields }
    try {
      const result = this.events.emit(event)
      if (result instanceof Promise) void result.catch(() => undefined)
    } catch {
      // Observability must not break a run.
    }
  }
}

function header(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body) as unknown
  } catch {
    return { raw: body }
  }
}
