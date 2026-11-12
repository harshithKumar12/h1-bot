import {
  AutomationError,
  AutomationManager,
  BUILTIN_TEMPLATES,
  nextCronTime,
  parseCron,
  type AutomationEvent,
  type AutomationEventSink,
  type AutomationPersistence,
  type TaskTemplate,
  type TriggerDefinition,
  type TriggerDedupeStore,
  type TriggerInput,
  type WebhookRequest,
  type WebhookResult,
  type WorkflowDefinition,
  type WorkflowInput,
  type WorkflowRunResult,
} from '@h1bot/automation'
import type { EntitlementPort, EventEnvelope, PermissionPort, RuntimePort, SecretsPort } from '@h1bot/contracts'

const MAX_EVENTS = 200

/** `Omit` over a union distributes so each trigger kind keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A trigger body as the HTTP layer receives it: the server adds the account. */
export type TriggerDraft = DistributiveOmit<TriggerInput, 'accountId'>

/**
 * A routine row for the desktop side panel. Routines are the automation
 * triggers that belong to the signed-in account; the row is derived, never
 * stored separately.
 */
export interface RoutineView {
  readonly id: string
  readonly botId: string
  readonly name: string
  readonly cadence: string
  readonly nextRun: string
  readonly state: 'scheduled' | 'paused'
}

/**
 * Automation event fan-out for the renderer (X1/X10).
 *
 * Events that belong to a durable task are also appended to that task's event
 * log, so the existing `/api/events/stream` fan-out and the task history show
 * them. Trigger-level events (for example a skipped schedule) have no task and
 * stay in this feed, served by `/api/automation/events/stream`.
 */
export class AutomationEventFeed implements AutomationEventSink {
  private readonly backlog: AutomationEvent[] = []
  private readonly listeners = new Set<(event: AutomationEvent) => void>()

  emit(event: AutomationEvent): void {
    this.backlog.push(event)
    if (this.backlog.length > MAX_EVENTS) this.backlog.splice(0, this.backlog.length - MAX_EVENTS)
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // One broken stream must not stop the rest.
      }
    }
  }

  subscribe(listener: (event: AutomationEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  list(): readonly AutomationEvent[] {
    return [...this.backlog]
  }

  close(): void {
    this.listeners.clear()
  }
}

export interface AutomationServiceOptions {
  readonly runtime: RuntimePort
  readonly permission: PermissionPort
  readonly entitlement: EntitlementPort
  readonly secrets?: SecretsPort
  readonly accountId: () => string | null
  readonly now?: () => number
  readonly logger?: (line: string) => void
  readonly tickMs?: number
  /** Write-through store; when present, definitions survive a process restart. */
  readonly persistence?: AutomationPersistence
  /**
   * Durable trigger dedupe (HX5). With it, webhook and schedule deliveries claim
   * a `trigger_dedupe` row before a workflow starts, so a replay is a duplicate.
   */
  readonly dedupeStore?: TriggerDedupeStore
}

/**
 * Owns the single `AutomationManager` for this server process.
 *
 * The manager's registries are in memory, so exactly one instance belongs to
 * the running local server. Runs still go through S4's durable runner and S6's
 * permission engine; this class only wires ports, a schedule tick and the event
 * feed together.
 */
export class AutomationService {
  readonly manager: AutomationManager
  readonly feed: AutomationEventFeed

  private readonly runtime: RuntimePort
  private readonly accountId: () => string | null
  private readonly now: () => number
  private readonly logger: (line: string) => void
  private readonly tickMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  /** Serialises runtime-event forwarding so two events cannot overlap a run. */
  private forwarding: Promise<void> = Promise.resolve()
  private unsubscribeRuntime: (() => void) | null = null

  constructor(options: AutomationServiceOptions) {
    this.runtime = options.runtime
    this.accountId = options.accountId
    this.now = options.now ?? (() => Date.now())
    this.logger = options.logger ?? (() => undefined)
    this.tickMs = Math.max(1_000, options.tickMs ?? 30_000)
    this.feed = new AutomationEventFeed()

    const runtime = options.runtime
    const feed = this.feed
    const sink: AutomationEventSink = {
      emit: (event) => {
        feed.emit(event)
        if (event.taskId === undefined) return
        const payload =
          event.payload !== null && typeof event.payload === 'object' && !Array.isArray(event.payload)
            ? (event.payload as Record<string, unknown>)
            : { value: event.payload ?? null }
        void runtime
          .appendEvent(event.taskId, event.type, {
            ...payload,
            automationEventId: event.id,
            ...(event.triggerId === undefined ? {} : { triggerId: event.triggerId }),
            ...(event.workflowId === undefined ? {} : { workflowId: event.workflowId }),
          })
          .catch(() => undefined)
      },
    }

    this.manager = new AutomationManager({
      runtime: options.runtime,
      permission: options.permission,
      entitlement: options.entitlement,
      ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
      ...(options.persistence === undefined ? {} : { persistence: options.persistence }),
      ...(options.dedupeStore === undefined ? {} : { dedupeStore: options.dedupeStore }),
      templates: BUILTIN_TEMPLATES,
      eventSink: sink,
      clock: this.now,
    })

    this.subscribeRuntimeEvents()
  }

  /**
   * Event triggers (X1) see every persisted runtime event, including tasks
   * created outside the automation manager. `DurableRuntime` exposes
   * `subscribeAll`; other `RuntimePort` doubles simply have no global stream.
   */
  private subscribeRuntimeEvents(): void {
    const source = this.runtime as RuntimePort & {
      subscribeAll?: (handler: (event: EventEnvelope) => void) => () => void
    }
    if (typeof source.subscribeAll !== 'function') return
    this.unsubscribeRuntime = source.subscribeAll((event) => this.enqueueRuntimeEvent(event))
  }

  private enqueueRuntimeEvent(event: EventEnvelope): void {
    this.forwarding = this.forwarding
      .then(async () => {
        try {
          await this.manager.handleEvent(event)
        } catch (error) {
          this.logger(
            `automation event ${event.type} failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      })
      .catch(() => undefined)
  }

  /** Current account id, or null when this computer is not paired yet. */
  get account(): string | null {
    return this.accountId()
  }

  // ------------------------------------------------------------- workflows

  async listWorkflows(accountId: string): Promise<WorkflowDefinition[]> {
    return this.manager.listWorkflows(accountId)
  }

  registerWorkflow(accountId: string, input: Omit<WorkflowInput, 'accountId'>): WorkflowDefinition {
    return this.manager.registerWorkflow({ ...input, accountId })
  }

  removeWorkflow(accountId: string, workflowId: string): void {
    const definition = this.manager.workflows.find(workflowId)
    if (definition === undefined || definition.accountId !== accountId) {
      throw new AutomationError('not_found', `Unknown workflow: ${workflowId}`)
    }
    this.manager.workflows.remove(workflowId)
  }

  async runWorkflow(
    accountId: string,
    workflowId: string,
    input: Readonly<Record<string, unknown>>,
    idempotencyKey?: string,
  ): Promise<WorkflowRunResult> {
    const definition = this.manager.workflows.find(workflowId)
    if (definition === undefined || definition.accountId !== accountId) {
      throw new AutomationError('not_found', `Unknown workflow: ${workflowId}`)
    }
    return this.manager.runWorkflow({
      workflowId,
      accountId,
      input,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    })
  }

  // -------------------------------------------------------------- triggers

  async listTriggers(accountId: string): Promise<TriggerDefinition[]> {
    return this.manager.listTriggers(accountId)
  }

  registerTrigger(accountId: string, input: TriggerDraft): TriggerDefinition {
    return this.manager.registerTrigger({ ...input, accountId })
  }

  /**
   * Pause or resume a trigger, returning the refreshed side-panel row. The
   * registry has no update method, so the row is removed and re-registered;
   * `createdAt` and `lastSlot` reset, which only means a paused schedule catches
   * the next slot after it resumes.
   */
  setTriggerEnabled(accountId: string, triggerId: string, enabled: boolean): RoutineView {
    const trigger = this.manager.triggers.get(triggerId)
    if (trigger.accountId !== accountId) {
      throw new AutomationError('trigger_not_found', `Unknown trigger: ${triggerId}`)
    }
    const input = { ...trigger, enabled } as unknown as TriggerInput
    this.manager.triggers.remove(triggerId)
    let updated: TriggerDefinition
    try {
      updated = this.manager.registerTrigger(input)
    } catch (error) {
      this.manager.triggers.register(trigger)
      throw error
    }
    return toRoutineView(updated, this.manager.workflows.find(updated.workflowId), this.now())
  }

  removeTrigger(accountId: string, triggerId: string): void {
    const trigger = this.manager.triggers.find(triggerId)
    if (trigger === undefined || trigger.accountId !== accountId) {
      throw new AutomationError('trigger_not_found', `Unknown trigger: ${triggerId}`)
    }
    this.manager.triggers.remove(triggerId)
  }

  async fireTrigger(
    accountId: string,
    triggerId: string,
    payload: Readonly<Record<string, unknown>> = {},
    idempotencyKey?: string,
  ): Promise<WorkflowRunResult> {
    const trigger = this.manager.triggers.get(triggerId)
    if (trigger.accountId !== accountId) {
      throw new AutomationError('trigger_not_found', `Unknown trigger: ${triggerId}`)
    }
    return this.manager.fireManualTrigger(triggerId, payload, idempotencyKey)
  }

  async handleWebhook(triggerId: string, request: WebhookRequest): Promise<WebhookResult> {
    return this.manager.handleWebhook(triggerId, request)
  }

  listTemplates(category?: string): TaskTemplate[] {
    return this.manager.listTemplates(category)
  }

  /** Persist a user template; built-ins stay in code and are always available. */
  async registerTemplate(accountId: string, template: TaskTemplate): Promise<TaskTemplate> {
    await this.manager.gate.requireAutomation(accountId)
    return this.manager.registerTemplate(template)
  }

  async removeTemplate(accountId: string, templateId: string): Promise<void> {
    await this.manager.gate.requireAutomation(accountId)
    if (!this.manager.removeTemplate(templateId)) {
      throw new AutomationError('template_not_found', `Unknown template: ${templateId}`)
    }
  }

  /** MCP servers with their tool lists; gated by the integrations feature (X7). */
  listMcpServers(accountId: string): ReturnType<AutomationManager['listMcpServers']> {
    return this.manager.listMcpServers(accountId)
  }

  /** Start the bounded schedule tick. Idempotent; the timer never holds the process open. */
  start(intervalMs = this.tickMs): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => {
      void this.tick()
    }, Math.max(1_000, intervalMs))
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  stop(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
  }

  /** One scheduler pass. Overlapping ticks are skipped rather than queued. */
  async tick(at = this.now()): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      await this.manager.tick(at)
    } catch (error) {
      this.logger(
        `automation tick failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.ticking = false
    }
  }

  /** Trigger rows for the side panel, shaped from the real registries. */
  async routines(accountId: string): Promise<RoutineView[]> {
    const triggers = await this.manager.listTriggers(accountId)
    return triggers.map((trigger) =>
      toRoutineView(trigger, this.manager.workflows.find(trigger.workflowId), this.now()),
    )
  }

  close(): void {
    this.stop()
    this.unsubscribeRuntime?.()
    this.unsubscribeRuntime = null
    this.feed.close()
  }
}

export function toRoutineView(
  trigger: TriggerDefinition,
  workflow: WorkflowDefinition | undefined,
  now: number,
): RoutineView {
  return {
    id: trigger.id,
    botId: workflow?.runner.botId ?? '',
    name: trigger.name,
    cadence: cadenceFor(trigger),
    nextRun: nextRunFor(trigger, now),
    state: trigger.enabled ? 'scheduled' : 'paused',
  }
}

function nextRunFor(trigger: TriggerDefinition, now: number): string {
  if (!trigger.enabled) return 'Paused'
  if (trigger.kind !== 'schedule') return 'On demand'
  try {
    const next = nextCronTime(parseCron(trigger.cron), now)
    return next === null ? 'No future run' : formatUtc(next)
  } catch {
    return 'Invalid schedule'
  }
}

function formatUtc(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

function cadenceFor(trigger: TriggerDefinition): string {
  switch (trigger.kind) {
    case 'schedule':
      return describeCron(trigger.cron)
    case 'manual':
      return 'Manual'
    case 'webhook':
      return 'Webhook'
    case 'event':
      return `On ${trigger.eventTypes.join(', ')}`
    case 'external':
      return 'External source'
  }
}

/** Honest one-line cadence for the common cron shapes; raw text otherwise. */
function describeCron(expression: string): string {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = expression.trim().split(/\s+/)
  if (
    minute === undefined ||
    hour === undefined ||
    dayOfMonth === undefined ||
    month === undefined ||
    dayOfWeek === undefined
  ) {
    return `Cron ${expression} (UTC)`
  }
  if (minute === '*' && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 'Every minute'
  }
  const everyMinutes = /^\*\/(\d+)$/.exec(minute)
  if (
    everyMinutes !== null &&
    hour === '*' &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    return `Every ${everyMinutes[1]} minutes`
  }
  if (
    /^\d+$/.test(minute) &&
    hour === '*' &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    return `Every hour at :${minute.padStart(2, '0')}`
  }
  if (
    /^\d+$/.test(minute) &&
    /^\d+$/.test(hour) &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    return `Every day at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  }
  const dayNames: Readonly<Record<string, string>> = {
    '0': 'Sundays',
    '1': 'Mondays',
    '2': 'Tuesdays',
    '3': 'Wednesdays',
    '4': 'Thursdays',
    '5': 'Fridays',
    '6': 'Saturdays',
    '7': 'Sundays',
  }
  const dayName = dayNames[dayOfWeek]
  if (
    /^\d+$/.test(minute) &&
    /^\d+$/.test(hour) &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayName !== undefined
  ) {
    return `${dayName} at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  }
  return `Cron ${expression} (UTC)`
}
