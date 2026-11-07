import { PERMISSION_LEVELS, type ModelRef, type PermissionLevel } from '@h1bot/contracts'
import { parseCron } from './cron.js'
import { AutomationError } from './errors.js'
import type {
  AgentDefinition,
  AgentInput,
  AgentPlanStep,
  AutomationEvent,
  AutomationEventSink,
  Condition,
  DelegationPolicy,
  Notifier,
  TriggerDefinition,
  TriggerInput,
  TriggerLedger,
  WorkflowAction,
  WorkflowDefinition,
  WorkflowInput,
  WorkflowStep,
} from './types.js'
import { DEFAULT_DELEGATION_POLICY } from './types.js'
import { validateCondition } from './conditions.js'
import type { AutomationPersistence } from './persistence.js'
import { newId, stableStringify } from './util.js'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_STEPS_PER_WORKFLOW = 5000
const MAX_NESTING = 20
const MAX_STEP_LIMIT = 10000
const DEFAULT_MAX_STEPS = 200
const MAX_LOOP_ITERATIONS = 1000
const DEFAULT_LOOP_ITERATIONS = 100
const MAX_STRING = 20_000

function invalid(message: string, details?: unknown): never {
  throw new AutomationError('invalid_definition', message, details)
}

export function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    invalid(`${field} must match ${ID_PATTERN}`)
  }
  return value
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  return requireId(value, field)
}

function requireString(value: unknown, field: string, maxLength = MAX_STRING): string {
  if (typeof value !== 'string' || value.trim() === '') invalid(`${field} must be a non-empty string`)
  const trimmed = value.trim()
  if (trimmed.length > maxLength) invalid(`${field} is longer than ${maxLength} characters`)
  return trimmed
}

function optionalString(value: unknown, field: string, maxLength = MAX_STRING): string | undefined {
  if (value === undefined || value === null) return undefined
  return requireString(value, field, maxLength)
}

function requirePermissionLevel(value: unknown, field: string): PermissionLevel {
  if (typeof value !== 'string' || !(PERMISSION_LEVELS as readonly string[]).includes(value)) {
    invalid(`${field} must be one of ${PERMISSION_LEVELS.join(', ')}`)
  }
  return value as PermissionLevel
}

function requireModel(value: unknown, field: string): ModelRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(`${field} must be an object with provider and model`)
  }
  const record = value as Record<string, unknown>
  const provider = requireString(record.provider, `${field}.provider`, 100)
  const model = requireString(record.model, `${field}.model`, 200)
  const baseUrl = optionalString(record.baseUrl, `${field}.baseUrl`, 500)
  return baseUrl === undefined ? { provider, model } : { provider, model, baseUrl }
}

export function validateRunner(
  value: unknown,
  field = 'runner',
): { readonly botId: string; readonly workspaceDir: string; readonly permissionLevel: PermissionLevel; readonly model: ModelRef } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(`${field} is required`)
  }
  const record = value as Record<string, unknown>
  return {
    botId: requireId(record.botId, `${field}.botId`),
    workspaceDir: requireString(record.workspaceDir, `${field}.workspaceDir`, 4000),
    permissionLevel: requirePermissionLevel(record.permissionLevel, `${field}.permissionLevel`),
    model: requireModel(record.model, `${field}.model`),
  }
}

function jsonSafe(value: unknown, field: string): void {
  try {
    stableStringify(value)
  } catch {
    invalid(`${field} must be JSON-serialisable`)
  }
}

function validateAction(action: unknown, definition: WorkflowInput, path: string): WorkflowAction {
  if (typeof action !== 'object' || action === null || Array.isArray(action)) {
    invalid(`${path} must be an action object`)
  }
  const record = action as Record<string, unknown>
  const type = record.type
  switch (type) {
    case 'run_task': {
      const goal = optionalString(record.goal, `${path}.goal`, 8000)
      const templateId = optionalString(record.templateId, `${path}.templateId`, 128)
      if (goal === undefined && templateId === undefined) {
        invalid(`${path} needs either goal or templateId`)
      }
      const parameters = record.parameters
      if (parameters !== undefined) {
        if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
          invalid(`${path}.parameters must be an object of strings`)
        }
        for (const [key, value] of Object.entries(parameters)) {
          requireString(value, `${path}.parameters.${key}`, 2000)
        }
      }
      return {
        type: 'run_task',
        ...(goal === undefined ? {} : { goal }),
        ...(optionalString(record.instructions, `${path}.instructions`, 20_000) === undefined
          ? {}
          : { instructions: optionalString(record.instructions, `${path}.instructions`, 20_000) }),
        ...(optionalId(record.botId, `${path}.botId`) === undefined
          ? {}
          : { botId: optionalId(record.botId, `${path}.botId`) }),
        ...(optionalString(record.workspaceDir, `${path}.workspaceDir`, 4000) === undefined
          ? {}
          : { workspaceDir: optionalString(record.workspaceDir, `${path}.workspaceDir`, 4000) }),
        ...(record.permissionLevel === undefined
          ? {}
          : { permissionLevel: requirePermissionLevel(record.permissionLevel, `${path}.permissionLevel`) }),
        ...(record.model === undefined ? {} : { model: requireModel(record.model, `${path}.model`) }),
        ...(templateId === undefined ? {} : { templateId }),
        ...(parameters === undefined
          ? {}
          : { parameters: parameters as Readonly<Record<string, string>> }),
        ...(optionalString(record.useResultAs, `${path}.useResultAs`, 64) === undefined
          ? {}
          : { useResultAs: optionalString(record.useResultAs, `${path}.useResultAs`, 64) }),
      }
    }
    case 'call_tool':
      return {
        type: 'call_tool',
        tool: requireString(record.tool, `${path}.tool`, 200),
        ...(record.input === undefined ? {} : { input: record.input }),
        ...(optionalString(record.useResultAs, `${path}.useResultAs`, 64) === undefined
          ? {}
          : { useResultAs: optionalString(record.useResultAs, `${path}.useResultAs`, 64) }),
      }
    case 'delegate':
      if (definition.agentId === undefined) {
        invalid(`${path} delegates, so the workflow needs an agentId`)
      }
      return {
        type: 'delegate',
        agentId: requireId(record.agentId, `${path}.agentId`),
        goal: requireString(record.goal, `${path}.goal`, 8000),
        ...(record.context === undefined ? {} : { context: record.context }),
        ...(optionalString(record.useResultAs, `${path}.useResultAs`, 64) === undefined
          ? {}
          : { useResultAs: optionalString(record.useResultAs, `${path}.useResultAs`, 64) }),
      }
    case 'set_variable': {
      const name = requireString(record.name, `${path}.name`, 64)
      if (!VARIABLE_PATTERN.test(name)) invalid(`${path}.name must be a valid variable name`)
      return { type: 'set_variable', name, value: record.value }
    }
    case 'emit':
      return {
        type: 'emit',
        eventType: requireString(record.eventType, `${path}.eventType`, 200),
        ...(record.payload === undefined ? {} : { payload: record.payload }),
      }
    case 'notify':
      return {
        type: 'notify',
        channel: requireString(record.channel, `${path}.channel`, 200),
        message: record.message,
      }
    case 'remember': {
      const scope = record.scope
      if (scope !== undefined && !['bot', 'workflow', 'agent', 'account'].includes(String(scope))) {
        invalid(`${path}.scope is not a valid memory scope`)
      }
      if (record.tags !== undefined && !Array.isArray(record.tags)) invalid(`${path}.tags must be an array`)
      return {
        type: 'remember',
        key: requireString(record.key, `${path}.key`, 200),
        value: record.value,
        ...(record.tags === undefined
          ? {}
          : { tags: (record.tags as unknown[]).map((tag, index) => requireString(tag, `${path}.tags[${index}]`, 100)) }),
        ...(scope === undefined ? {} : { scope: scope as 'bot' | 'workflow' | 'agent' | 'account' }),
      }
    }
    case 'stop':
      return {
        type: 'stop',
        ...(optionalString(record.reason, `${path}.reason`, 500) === undefined
          ? {}
          : { reason: optionalString(record.reason, `${path}.reason`, 500) }),
      }
    default:
      invalid(`${path}.type "${String(type)}" is not a supported action`)
  }
}

function validateStep(step: unknown, definition: WorkflowInput, path: string, depth: number): WorkflowStep {
  if (depth > MAX_NESTING) invalid(`${path} is nested more than ${MAX_NESTING} levels`)
  if (typeof step !== 'object' || step === null || Array.isArray(step)) {
    invalid(`${path} must be a workflow step`)
  }
  const record = step as Record<string, unknown>
  switch (record.kind) {
    case 'action':
      return { kind: 'action', action: validateAction(record.action, definition, `${path}.action`) }
    case 'branch': {
      validateCondition(record.condition, `${path}.condition`)
      const thenSteps = validateSteps(record.then, definition, `${path}.then`, depth + 1)
      if (thenSteps.length === 0) invalid(`${path}.then must contain at least one step`)
      const elseSteps =
        record.else === undefined ? undefined : validateSteps(record.else, definition, `${path}.else`, depth + 1)
      return {
        kind: 'branch',
        condition: record.condition as Condition,
        // eslint-disable-next-line unicorn/no-thenable -- `then` is the workflow DSL field name.
        then: thenSteps,
        ...(elseSteps === undefined ? {} : { else: elseSteps }),
      }
    }
    case 'loop': {
      jsonSafe(record.over, `${path}.over`)
      const itemVar = optionalString(record.itemVar, `${path}.itemVar`, 64) ?? 'item'
      const indexVar = optionalString(record.indexVar, `${path}.indexVar`, 64) ?? 'index'
      if (!VARIABLE_PATTERN.test(itemVar)) invalid(`${path}.itemVar must be a valid variable name`)
      if (!VARIABLE_PATTERN.test(indexVar)) invalid(`${path}.indexVar must be a valid variable name`)
      const maxIterations = record.maxIterations ?? DEFAULT_LOOP_ITERATIONS
      if (
        typeof maxIterations !== 'number' ||
        !Number.isInteger(maxIterations) ||
        maxIterations < 1 ||
        maxIterations > MAX_LOOP_ITERATIONS
      ) {
        invalid(`${path}.maxIterations must be an integer between 1 and ${MAX_LOOP_ITERATIONS}`)
      }
      const body = validateSteps(record.body, definition, `${path}.body`, depth + 1)
      if (body.length === 0) invalid(`${path}.body must contain at least one step`)
      return { kind: 'loop', over: record.over, itemVar, indexVar, maxIterations, body }
    }
    default:
      invalid(`${path}.kind "${String(record.kind)}" is not a supported step`)
  }
}

function validateSteps(steps: unknown, definition: WorkflowInput, path: string, depth: number): WorkflowStep[] {
  if (!Array.isArray(steps) || steps.length === 0) invalid(`${path} must be a non-empty array of steps`)
  return steps.map((step, index) => validateStep(step, definition, `${path}[${index}]`, depth))
}

function countSteps(steps: readonly WorkflowStep[], total = { value: 0 }): number {
  for (const step of steps) {
    total.value += 1
    if (step.kind === 'branch') {
      countSteps(step.then, total)
      if (step.else) countSteps(step.else, total)
    } else if (step.kind === 'loop') {
      countSteps(step.body, total)
    }
  }
  return total.value
}

export function normalizeWorkflow(input: WorkflowInput, now: number): WorkflowDefinition {
  const id = input.id === undefined ? newId('wf') : requireId(input.id, 'workflow.id')
  const name = requireString(input.name, 'workflow.name', 200)
  const accountId = requireId(input.accountId, 'workflow.accountId')
  const runner = validateRunner(input.runner)
  const agentId = optionalId(input.agentId, 'workflow.agentId')
  const maxSteps = input.maxSteps ?? DEFAULT_MAX_STEPS
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEP_LIMIT) {
    invalid(`workflow.maxSteps must be an integer between 1 and ${MAX_STEP_LIMIT}`)
  }
  const draft: WorkflowInput = { ...input, id, name, accountId, runner, ...(agentId === undefined ? {} : { agentId }), maxSteps, enabled: input.enabled ?? true }
  const steps = validateSteps(input.steps, draft, 'workflow.steps', 0)
  const total = countSteps(steps)
  if (total > MAX_STEPS_PER_WORKFLOW) invalid(`workflow has more than ${MAX_STEPS_PER_WORKFLOW} steps`)
  if (total > maxSteps) invalid(`workflow has ${total} steps but maxSteps is ${maxSteps}`)
  const variables = input.variables ?? {}
  jsonSafe(variables, 'workflow.variables')
  return Object.freeze({
    id,
    name,
    accountId,
    description: optionalString(input.description, 'workflow.description', 2000),
    enabled: input.enabled ?? true,
    runner,
    ...(agentId === undefined ? {} : { agentId }),
    variables,
    maxSteps,
    steps,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  })
}

export class WorkflowRegistry {
  private readonly workflows = new Map<string, WorkflowDefinition>()
  private readonly now: () => number
  private readonly persistence: AutomationPersistence | undefined

  constructor(options: { readonly now?: () => number; readonly persistence?: AutomationPersistence } = {}) {
    this.now = options.now ?? Date.now
    this.persistence = options.persistence
  }

  /** Restore definitions saved by a previous process. Corrupt rows are skipped. */
  hydrate(definitions: readonly WorkflowDefinition[]): void {
    for (const definition of definitions) {
      try {
        const normalized = normalizeWorkflow(definition, definition.createdAt)
        this.workflows.set(normalized.id, normalized)
      } catch {
        // A bad row must not stop the server from opening; re-saving it would
        // only overwrite the evidence, so leave it untouched.
      }
    }
  }

  register(input: WorkflowInput): WorkflowDefinition {
    const definition = normalizeWorkflow(input, this.now())
    if (this.workflows.has(definition.id)) {
      throw new AutomationError('already_exists', `Workflow ${definition.id} already exists`)
    }
    this.workflows.set(definition.id, definition)
    this.persistence?.saveWorkflow(definition)
    return definition
  }

  get(id: string): WorkflowDefinition {
    const definition = this.workflows.get(id)
    if (!definition) throw new AutomationError('not_found', `Unknown workflow: ${id}`)
    return definition
  }

  find(id: string): WorkflowDefinition | undefined {
    return this.workflows.get(id)
  }

  list(accountId?: string): WorkflowDefinition[] {
    const all = [...this.workflows.values()]
    return accountId === undefined ? all : all.filter((workflow) => workflow.accountId === accountId)
  }

  remove(id: string): boolean {
    const removed = this.workflows.delete(id)
    if (removed) this.persistence?.deleteWorkflow(id)
    return removed
  }
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export function normalizeTrigger(input: TriggerInput, now: number): TriggerDefinition {
  const id = input.id === undefined ? newId('trg') : requireId(input.id, 'trigger.id')
  const name = requireString(input.name, 'trigger.name', 200)
  const accountId = requireId(input.accountId, 'trigger.accountId')
  const workflowId = requireId(input.workflowId, 'trigger.workflowId')
  const enabled = input.enabled ?? true
  const base = { id, name, accountId, workflowId, enabled, createdAt: now, updatedAt: now }

  switch (input.kind) {
    case 'schedule': {
      const cron = parseCron(requireString(input.cron, 'trigger.cron', 200))
      return {
        ...base,
        kind: 'schedule',
        cron: cron.expression,
        ...(input.catchUp === undefined ? {} : { catchUp: input.catchUp }),
      }
    }
    case 'webhook': {
      const path = requireString(input.path, 'trigger.path', 200)
      if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(path) || path.includes('..')) {
        throw new AutomationError('invalid_webhook_path', `Invalid webhook path: ${path}`)
      }
      const toleranceMs = input.toleranceMs ?? 5 * 60_000
      if (!Number.isInteger(toleranceMs) || toleranceMs < 30_000 || toleranceMs > 24 * 60 * 60_000) {
        invalid('trigger.toleranceMs must be between 30000 and 86400000')
      }
      return {
        ...base,
        kind: 'webhook',
        path,
        secretKey: requireString(input.secretKey, 'trigger.secretKey', 200),
        toleranceMs,
      }
    }
    case 'event': {
      if (!Array.isArray(input.eventTypes) || input.eventTypes.length === 0 || input.eventTypes.length > 50) {
        invalid('trigger.eventTypes must contain 1 to 50 event types')
      }
      return {
        ...base,
        kind: 'event',
        eventTypes: input.eventTypes.map((eventType, index) => requireString(eventType, `trigger.eventTypes[${index}]`, 200)),
        ...(input.botId === undefined ? {} : { botId: requireId(input.botId, 'trigger.botId') }),
      }
    }
    case 'manual':
      return { ...base, kind: 'manual' }
    case 'external': {
      const pollIntervalMs = input.pollIntervalMs ?? 60_000
      if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 1_000 || pollIntervalMs > 86_400_000) {
        invalid('trigger.pollIntervalMs must be between 1000 and 86400000')
      }
      return {
        ...base,
        kind: 'external',
        sourceId: requireId(input.sourceId, 'trigger.sourceId'),
        pollIntervalMs,
      }
    }
    default:
      invalid('trigger.kind is not supported')
  }
}

export class TriggerRegistry {
  private readonly triggers = new Map<string, TriggerDefinition>()
  private readonly externalPolls = new Map<string, number>()
  private readonly now: () => number
  private readonly persistence: AutomationPersistence | undefined

  constructor(options: { readonly now?: () => number; readonly persistence?: AutomationPersistence } = {}) {
    this.now = options.now ?? Date.now
    this.persistence = options.persistence
  }

  /** Restore definitions saved by a previous process. Corrupt rows are skipped. */
  hydrate(definitions: readonly TriggerDefinition[]): void {
    for (const definition of definitions) {
      try {
        const normalized = normalizeTrigger(definition as TriggerInput, definition.createdAt ?? this.now())
        const restored = {
          ...normalized,
          createdAt: definition.createdAt ?? normalized.createdAt,
          updatedAt: definition.updatedAt ?? normalized.updatedAt,
          ...(normalized.kind === 'schedule' && definition.kind === 'schedule' && definition.lastSlot !== undefined
            ? { lastSlot: definition.lastSlot }
            : {}),
        } as TriggerDefinition
        this.triggers.set(restored.id, restored)
      } catch {
        // A bad row must not stop the server from opening.
      }
    }
  }

  register(input: TriggerInput): TriggerDefinition {
    const existing = input.id === undefined ? undefined : this.triggers.get(input.id)
    if (existing !== undefined) {
      throw new AutomationError('already_exists', `Trigger ${input.id} already exists`)
    }
    const definition = normalizeTrigger(input, this.now())
    if (this.triggers.has(definition.id)) {
      throw new AutomationError('already_exists', `Trigger ${definition.id} already exists`)
    }
    this.triggers.set(definition.id, definition)
    this.persistence?.saveTrigger(definition)
    return definition
  }

  get(id: string): TriggerDefinition {
    const trigger = this.triggers.get(id)
    if (!trigger) throw new AutomationError('trigger_not_found', `Unknown trigger: ${id}`)
    return trigger
  }

  find(id: string): TriggerDefinition | undefined {
    return this.triggers.get(id)
  }

  list(accountId?: string): TriggerDefinition[] {
    const all = [...this.triggers.values()]
    return accountId === undefined ? all : all.filter((trigger) => trigger.accountId === accountId)
  }

  findWebhook(path: string): TriggerDefinition | undefined {
    return [...this.triggers.values()].find(
      (trigger) => trigger.kind === 'webhook' && trigger.path === path && trigger.enabled,
    )
  }

  markScheduleFired(id: string, slot: number): void {
    const trigger = this.triggers.get(id)
    if (!trigger || trigger.kind !== 'schedule') return
    const updated = { ...trigger, lastSlot: slot, updatedAt: this.now() }
    this.triggers.set(id, updated)
    this.persistence?.saveTrigger(updated)
  }

  externalSince(id: string): number {
    return this.externalPolls.get(id) ?? 0
  }

  markExternalPolled(id: string, at: number): void {
    this.externalPolls.set(id, at)
  }

  remove(id: string): boolean {
    const removed = this.triggers.delete(id)
    if (removed) this.persistence?.deleteTrigger(id)
    return removed
  }
}

/** Durable-ish dedupe ledger. S7 can back this with SQLite; the default is in-memory. */
export class InMemoryTriggerLedger implements TriggerLedger {
  private readonly claimed = new Set<string>()

  async claim(key: string): Promise<boolean> {
    if (this.claimed.has(key)) return false
    this.claimed.add(key)
    return true
  }

  async has(key: string): Promise<boolean> {
    return this.claimed.has(key)
  }

  size(): number {
    return this.claimed.size
  }
}

export class InMemoryEventBus implements AutomationEventSink {
  private readonly events: AutomationEvent[] = []
  private readonly handlers = new Set<(event: AutomationEvent) => void>()

  emit(event: AutomationEvent): void {
    this.events.push(event)
    for (const handler of this.handlers) handler(event)
  }

  subscribe(handler: (event: AutomationEvent) => void): () => void {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  list(): readonly AutomationEvent[] {
    return [...this.events]
  }
}

export class RecordingNotifier implements Notifier {
  readonly messages: { channel: string; message: string }[] = []

  async notify(channel: string, message: string): Promise<void> {
    this.messages.push({ channel, message })
  }
}

export const NOOP_NOTIFIER: Notifier = Object.freeze({
  async notify(): Promise<void> {
    /* intentionally empty */
  },
})

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function validatePlanStep(value: unknown, path: string): AgentPlanStep {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(`${path} must be an object`)
  const record = value as Record<string, unknown>
  return {
    title: requireString(record.title, `${path}.title`, 500),
    ...(optionalString(record.detail, `${path}.detail`, 2000) === undefined
      ? {}
      : { detail: optionalString(record.detail, `${path}.detail`, 2000) }),
  }
}

export function normalizeAgent(input: AgentInput, now: number): AgentDefinition {
  const id = input.id === undefined ? newId('agent') : requireId(input.id, 'agent.id')
  const name = requireString(input.name, 'agent.name', 200)
  const accountId = requireId(input.accountId, 'agent.accountId')
  const goalTemplate = requireString(input.goalTemplate, 'agent.goalTemplate', 8000)
  const runner = validateRunner(input.runner)
  if (!Array.isArray(input.plan) || input.plan.length === 0) invalid('agent.plan must contain at least one step')
  if (input.plan.length > 100) invalid('agent.plan has more than 100 steps')
  const plan = input.plan.map((step, index) => validatePlanStep(step, `agent.plan[${index}]`))
  const tools = input.tools?.map((tool, index) => requireString(tool, `agent.tools[${index}]`, 200))
  const allowedDelegateAgentIds = input.allowedDelegateAgentIds?.map((agentId, index) =>
    requireId(agentId, `agent.allowedDelegateAgentIds[${index}]`),
  )
  const maxDelegations = input.maxDelegations ?? DEFAULT_DELEGATION_POLICY.maxDelegationsPerAgent
  if (!Number.isInteger(maxDelegations) || maxDelegations < 0 || maxDelegations > 50) {
    invalid('agent.maxDelegations must be an integer between 0 and 50')
  }
  return Object.freeze({
    id,
    name,
    accountId,
    description: optionalString(input.description, 'agent.description', 2000),
    goalTemplate,
    instructions: optionalString(input.instructions, 'agent.instructions', 20_000),
    runner,
    plan,
    ...(tools === undefined ? {} : { tools }),
    maxDelegations,
    ...(allowedDelegateAgentIds === undefined ? {} : { allowedDelegateAgentIds }),
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  })
}

export class AgentRegistry {
  private readonly agents = new Map<string, AgentDefinition>()
  private readonly now: () => number

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  register(input: AgentInput): AgentDefinition {
    const definition = normalizeAgent(input, this.now())
    if (this.agents.has(definition.id)) {
      throw new AutomationError('already_exists', `Agent ${definition.id} already exists`)
    }
    this.agents.set(definition.id, definition)
    return definition
  }

  get(id: string): AgentDefinition {
    const agent = this.agents.get(id)
    if (!agent) throw new AutomationError('not_found', `Unknown agent: ${id}`)
    return agent
  }

  list(accountId?: string): AgentDefinition[] {
    const all = [...this.agents.values()]
    return accountId === undefined ? all : all.filter((agent) => agent.accountId === accountId)
  }

  remove(id: string): boolean {
    return this.agents.delete(id)
  }
}

/** A policy object is immutable; callers can override the defaults per manager. */
export function resolveDelegationPolicy(overrides: Partial<DelegationPolicy> = {}): DelegationPolicy {
  return Object.freeze({
    maxDepth: overrides.maxDepth ?? DEFAULT_DELEGATION_POLICY.maxDepth,
    maxDelegationsPerAgent:
      overrides.maxDelegationsPerAgent ?? DEFAULT_DELEGATION_POLICY.maxDelegationsPerAgent,
    denyPermissionEscalation:
      overrides.denyPermissionEscalation ?? DEFAULT_DELEGATION_POLICY.denyPermissionEscalation,
    requireApprovalForCrossBot:
      overrides.requireApprovalForCrossBot ?? DEFAULT_DELEGATION_POLICY.requireApprovalForCrossBot,
  })
}
