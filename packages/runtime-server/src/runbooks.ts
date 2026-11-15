import type { ModelRef, PermissionLevel, RiskTier } from '@h1bot/contracts'
import { RISK_TIERS } from '@h1bot/contracts'
import {
  DelegationService,
  type DelegationChildStatus,
  type DelegationTaskFactory,
  type DelegationTaskRequest,
  type ParentScopeResolver,
  type ParentTaskScope,
} from '@h1bot/automation'
import { DurableRuntime } from '@h1bot/runtime'
import {
  RUNBOOKS,
  findRunbook,
  interpolateGoal,
  planRunbook,
  roleById,
  validateRunbooks,
  type DelegationPlanEntry,
  type RunbookDefinition,
  type RunbookPhase,
  type RunbookStep,
} from '@h1bot/skills-agency'
import { badRequest, conflict, notFound } from './errors.js'

/**
 * Runbooks delegate each phase to the role sub-agents the catalog names.
 *
 * The parent task is a container: it holds the todo plan and the phase
 * checkpoints, and it never calls a tool itself. Every step is a real delegated
 * child task created through `DelegationService`, so the child's allow-list and
 * risk cap are enforced by `DurableRuntime.gateToolCall` before policy runs. A
 * role prompt is only text sent to the model; it cannot widen the delegation.
 *
 * The run registry is in memory on purpose: the work, the approvals and the
 * child tasks are durable rows, so a restart loses the run's own bookkeeping but
 * never the work. Checkpoints are answered by a human through the local API.
 */

export type RunbookRunStatus =
  | 'running'
  | 'waiting_approval'
  | 'awaiting_checkpoint'
  | 'done'
  | 'cancelled'
  | 'failed'

export type RunbookStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
export type RunbookPhaseStatus =
  | 'pending'
  | 'running'
  | 'awaiting_checkpoint'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface RunbookStepView {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly roleId: string
  readonly roleName: string
  readonly toolNeeds: readonly string[]
  readonly permissionLevel: PermissionLevel
  readonly maxRiskTier: RiskTier
  readonly allowedTools: readonly string[]
  readonly status: RunbookStepStatus
  readonly childTaskId?: string
  readonly error?: string
}

export interface RunbookPhaseView {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly checkpoint: true
  readonly status: RunbookPhaseStatus
  readonly steps: readonly RunbookStepView[]
}

export interface RunbookRunView {
  readonly runId: string
  readonly runbookId: string
  readonly runbookName: string
  readonly goal: string
  readonly botId: string
  readonly workspaceDir: string
  readonly parentTaskId: string
  readonly status: RunbookRunStatus
  readonly currentPhaseId?: string
  readonly phases: readonly RunbookPhaseView[]
  readonly pendingCheckpoint?: { readonly phaseId: string; readonly askedAt: number }
  readonly pendingApproval?: {
    readonly phaseId: string
    readonly stepId: string
    readonly childTaskId: string
  }
  readonly error?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface StartRunbookInput {
  readonly runbookId: string
  readonly goal: string
  readonly botId: string
  readonly accountId: string
  readonly workspaceDir: string
  readonly model: ModelRef
}

export interface RunbookServiceOptions {
  readonly runtime: DurableRuntime
  readonly now?: () => number
  readonly logger?: (line: string) => void
}

interface StepState {
  status: RunbookStepStatus
  childTaskId?: string
  error?: string
}

interface PendingChild {
  readonly plan: DelegationPlanEntry
  readonly step: RunbookStep
  readonly model: ModelRef
  readonly workspaceDir: string
}

interface RunbookRecord {
  readonly runId: string
  readonly definition: RunbookDefinition
  readonly plan: readonly DelegationPlanEntry[]
  readonly planByStep: ReadonlyMap<string, DelegationPlanEntry>
  readonly goal: string
  readonly accountId: string
  readonly botId: string
  readonly workspaceDir: string
  readonly parentTaskId: string
  readonly model: ModelRef
  readonly createdAt: number
  status: RunbookRunStatus
  cancelled: boolean
  currentPhaseId?: string
  readonly phaseStatus: Map<string, RunbookPhaseStatus>
  readonly steps: Map<string, StepState>
  pendingCheckpoint?: { phaseId: string; askedAt: number }
  pendingApproval?: { phaseId: string; stepId: string; childTaskId: string }
  error?: string
  updatedAt: number
  decide?: (approved: boolean) => void
  resume?: () => void
}

const PERMISSION_RANK: Readonly<Record<PermissionLevel, number>> = Object.freeze({
  read_only: 0,
  workspace_write: 1,
  restricted_shell: 2,
})

function stepKey(phase: RunbookPhase, step: RunbookStep): string {
  return `${phase.id}/${step.id}`
}

function highestPermission(plan: readonly DelegationPlanEntry[]): PermissionLevel {
  let level: PermissionLevel = 'read_only'
  for (const entry of plan) {
    if (PERMISSION_RANK[entry.permissionLevel] > PERMISSION_RANK[level]) level = entry.permissionLevel
  }
  return level
}

function tierRank(tier: RiskTier): number {
  const rank = RISK_TIERS.indexOf(tier)
  return rank < 0 ? 0 : rank
}

function highestTier(plan: readonly DelegationPlanEntry[]): RiskTier {
  let tier: RiskTier = 'tier1'
  for (const entry of plan) {
    if (tierRank(entry.maxRiskTier) > tierRank(tier)) tier = entry.maxRiskTier
  }
  return tier
}

/** The union of every step's allow-list: the container's own (never used) scope. */
function unionTools(plan: readonly DelegationPlanEntry[]): readonly string[] {
  const tools = new Set<string>()
  for (const entry of plan) for (const tool of entry.allowedTools) tools.add(tool)
  return [...tools]
}

/** Creates the child task and reports nothing back: the run tracks it itself. */
class RunbookTaskFactory implements DelegationTaskFactory {
  private readonly runtime: DurableRuntime
  private readonly pending: Map<string, PendingChild>

  constructor(runtime: DurableRuntime, pending: Map<string, PendingChild>) {
    this.runtime = runtime
    this.pending = pending
  }

  async createChildTask(request: DelegationTaskRequest): Promise<{ readonly taskId: string }> {
    const child = this.pending.get(request.parentTaskId)
    if (child === undefined) {
      throw new Error(`No runbook step is waiting for parent ${request.parentTaskId}`)
    }
    this.pending.delete(request.parentTaskId)
    const task = await this.runtime.createTask(
      {
        botId: request.botId,
        goal: request.goal,
        workspaceDir: request.workspaceDir ?? child.workspaceDir,
        permissionLevel: child.plan.permissionLevel,
        model: child.model,
        parentId: request.parentTaskId,
        ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
      },
      {
        todos: [
          {
            id: child.step.id,
            title: child.step.title,
            ...(request.instructions === undefined ? {} : { detail: request.instructions }),
          },
        ],
      },
    )
    return { taskId: task.id }
  }

  async childStatus(taskId: string): Promise<DelegationChildStatus> {
    const task = await this.runtime.getTask(taskId)
    if (task === null) return 'unknown'
    switch (task.state) {
      case 'done':
        return 'done'
      case 'failed':
        return 'failed'
      case 'cancelled':
        return 'cancelled'
      case 'waiting_approval':
        return 'waiting_approval'
      default:
        return 'running'
    }
  }
}

export class RunbookService {
  private readonly runtime: DurableRuntime
  private readonly now: () => number
  private readonly logger: (line: string) => void
  private readonly delegation: DelegationService
  private readonly scopes = new Map<string, ParentTaskScope>()
  private readonly pendingChildren = new Map<string, PendingChild>()
  private readonly runs = new Map<string, RunbookRecord>()
  private counter = 0

  constructor(options: RunbookServiceOptions) {
    // A definition that names a renamed role must fail here, not mid-run.
    validateRunbooks(RUNBOOKS)
    this.runtime = options.runtime
    this.now = options.now ?? (() => Date.now())
    this.logger = options.logger ?? (() => undefined)

    const factory = new RunbookTaskFactory(this.runtime, this.pendingChildren)
    const parentScope: ParentScopeResolver = {
      scopeOf: (taskId) => this.scopes.get(taskId),
    }
    this.delegation = new DelegationService({
      taskFactory: factory,
      parentScope,
      now: this.now,
    })
    // The runtime enforces the child's allow-list and risk cap on every call.
    this.runtime.attachDelegation(this.delegation)
  }

  /** Run rows for one account, newest first. */
  list(accountId: string): readonly RunbookRunView[] {
    return [...this.runs.values()]
      .filter((record) => record.accountId === accountId)
      .toSorted((left, right) => right.createdAt - left.createdAt)
      .map((record) => this.view(record))
  }

  status(accountId: string, runId: string): RunbookRunView {
    return this.view(this.requireRun(accountId, runId))
  }

  /**
   * Create the container task and the plan, then start the first phase. The
   * response is the row as it is now; the run continues in the background.
   */
  async start(input: StartRunbookInput): Promise<RunbookRunView> {
    const definition = findRunbook(input.runbookId)
    if (definition === undefined) {
      throw notFound('unknown_runbook', `No runbook has the id ${input.runbookId}`)
    }
    const goal = input.goal.trim()
    if (goal === '') throw badRequest('invalid_goal', 'A runbook needs a goal.')
    const plan = planRunbook(definition)
    const todos = definition.phases.flatMap((phase) =>
      phase.steps.map((step) => ({
        id: stepKey(phase, step),
        title: `${phase.title}: ${step.title}`,
        detail: interpolateGoal(step.detail, goal),
        tools: [...step.toolNeeds],
      })),
    )
    const parent = await this.runtime.createTask(
      {
        botId: input.botId,
        goal,
        workspaceDir: input.workspaceDir,
        permissionLevel: highestPermission(plan),
        model: input.model,
        instructions: `Runbook: ${definition.name}. Goal: ${goal}`,
      },
      { todos },
    )
    this.scopes.set(parent.id, {
      allowedTools: unionTools(plan),
      maxRiskTier: highestTier(plan),
      approvalOwner: input.accountId,
    })

    this.counter += 1
    const runId = `runbook_run_${this.counter}_${this.now().toString(36)}`
    const planByStep = new Map(plan.map((entry) => [entry.stepId, entry]))
    const record: RunbookRecord = {
      runId,
      definition,
      plan,
      planByStep,
      goal,
      accountId: input.accountId,
      botId: input.botId,
      workspaceDir: input.workspaceDir,
      parentTaskId: parent.id,
      model: input.model,
      createdAt: this.now(),
      status: 'running',
      cancelled: false,
      phaseStatus: new Map(definition.phases.map((phase) => [phase.id, 'pending'])),
      steps: new Map(
        definition.phases.flatMap((phase) =>
          phase.steps.map((step) => [stepKey(phase, step), { status: 'pending' as const }] as const),
        ),
      ),
      updatedAt: this.now(),
    }
    this.runs.set(runId, record)
    this.touch(record)
    void this.drive(record)
    return this.view(record)
  }

  /** Approve the open phase checkpoint and continue with the next phase. */
  approveCheckpoint(accountId: string, runId: string, phaseId: string, by: string): RunbookRunView {
    const record = this.requireRun(accountId, runId)
    const open = record.pendingCheckpoint
    if (record.status !== 'awaiting_checkpoint' || open === undefined || open.phaseId !== phaseId) {
      throw conflict('checkpoint_not_open', 'That phase checkpoint is not waiting for approval.')
    }
    record.pendingCheckpoint = undefined
    record.phaseStatus.set(phaseId, 'done')
    const decide = record.decide
    record.decide = undefined
    void this.append(record, 'runbook.checkpoint.approved', { phaseId, by })
    decide?.(true)
    return this.view(record)
  }

  /** Reject the open phase checkpoint; the run stops and the parent is cancelled. */
  rejectCheckpoint(accountId: string, runId: string, phaseId: string, by: string): RunbookRunView {
    const record = this.requireRun(accountId, runId)
    const open = record.pendingCheckpoint
    if (record.status !== 'awaiting_checkpoint' || open === undefined || open.phaseId !== phaseId) {
      throw conflict('checkpoint_not_open', 'That phase checkpoint is not waiting for approval.')
    }
    record.pendingCheckpoint = undefined
    const decide = record.decide
    record.decide = undefined
    void this.append(record, 'runbook.checkpoint.rejected', { phaseId, by })
    decide?.(false)
    return this.view(record)
  }

  /**
   * A child stalled on a tool approval. The human uses the existing approval
   * routes to decide; this only tells the run to continue with that child.
   */
  resume(accountId: string, runId: string): RunbookRunView {
    const record = this.requireRun(accountId, runId)
    if (record.status !== 'waiting_approval' || record.resume === undefined) {
      throw conflict('run_not_waiting', 'That run is not waiting for a tool approval.')
    }
    const resume = record.resume
    record.resume = undefined
    resume()
    return this.view(record)
  }

  /** Stop a run, the child task in flight and the phase it was in. */
  async cancel(accountId: string, runId: string): Promise<RunbookRunView> {
    const record = this.requireRun(accountId, runId)
    if (record.status === 'done' || record.status === 'cancelled' || record.status === 'failed') {
      return this.view(record)
    }
    record.status = 'cancelled'
    record.cancelled = true
    record.error = 'The run was cancelled.'
    record.pendingCheckpoint = undefined
    record.pendingApproval = undefined
    if (record.currentPhaseId !== undefined) {
      record.phaseStatus.set(record.currentPhaseId, 'cancelled')
    }
    for (const state of record.steps.values()) {
      if (state.status !== 'running') continue
      state.status = 'cancelled'
      state.error = 'The run was cancelled.'
    }
    this.touch(record)
    // Resolve whichever wait the phase loop is parked on, then stop the child so
    // the work actually ends instead of finishing after the run says cancelled.
    record.decide?.(false)
    record.decide = undefined
    record.resume?.()
    record.resume = undefined
    await this.syncTodos(record)
    for (const state of record.steps.values()) {
      if (state.status !== 'cancelled' || state.childTaskId === undefined) continue
      await this.runtime.cancel(state.childTaskId).catch(() => undefined)
    }
    await this.transitionParent(record, 'cancelled')
    await this.append(record, 'runbook.cancelled', { by: 'human' })
    return this.view(record)
  }

  // ------------------------------------------------------------------ internals

  private async drive(record: RunbookRecord): Promise<void> {
    try {
      await this.transitionParent(record, 'running')
      record.status = 'running'
      for (const phase of record.definition.phases) {
        if (record.cancelled) return
        record.currentPhaseId = phase.id
        record.phaseStatus.set(phase.id, 'running')
        this.touch(record)
        await this.syncTodos(record)
        await this.append(record, 'runbook.phase.started', {
          phaseId: phase.id,
          title: phase.title,
          checkpoint: phase.checkpoint,
        })
        for (const step of phase.steps) {
          if (record.cancelled) return
          await this.runStep(record, phase, step)
        }
        if (record.cancelled) return
        const approved = await this.awaitCheckpoint(record, phase)
        if (record.cancelled) return
        if (!approved) {
          record.status = 'cancelled'
          record.error = 'The phase checkpoint was rejected.'
          record.phaseStatus.set(phase.id, 'failed')
          this.touch(record)
          await this.syncTodos(record)
          await this.transitionParent(record, 'cancelled')
          return
        }
        record.phaseStatus.set(phase.id, 'done')
        record.status = 'running'
        record.currentPhaseId = undefined
        this.touch(record)
        await this.syncTodos(record)
      }
      record.status = 'done'
      this.touch(record)
      await this.syncTodos(record)
      await this.transitionParent(record, 'done')
      await this.append(record, 'runbook.done', { runId: record.runId, phases: record.definition.phases.length })
    } catch (error) {
      // A cancel already settled the run; nothing here should overwrite it.
      if (record.cancelled) return
      const message = error instanceof Error ? error.message : String(error)
      record.status = 'failed'
      record.error = message
      for (const state of record.steps.values()) {
        if (state.status === 'running') state.status = 'failed'
      }
      this.touch(record)
      await this.syncTodos(record).catch(() => undefined)
      await this.transitionParent(record, 'failed').catch(() => undefined)
      await this.append(record, 'runbook.failed', { message }).catch(() => undefined)
      this.logger(`runbook ${record.runId} failed: ${message}`)
    }
  }

  private async runStep(
    record: RunbookRecord,
    phase: RunbookPhase,
    step: RunbookStep,
  ): Promise<void> {
    const key = stepKey(phase, step)
    const state = record.steps.get(key)
    if (state === undefined) throw new Error(`The run is missing its step ${key}`)
    const plan = record.planByStep.get(step.id)
    if (plan === undefined) throw new Error(`The run is missing the plan for ${step.id}`)
    const role = roleById(step.roleId)

    state.status = 'running'
    delete state.error
    this.touch(record)
    await this.syncTodos(record)

    this.pendingChildren.set(record.parentTaskId, {
      plan,
      step,
      model: record.model,
      workspaceDir: record.workspaceDir,
    })
    let childTaskId: string
    try {
      const child = await this.delegation.delegate({
        parentTaskId: record.parentTaskId,
        botId: record.botId,
        goal: `${record.definition.name}: ${step.title}`,
        instructions: interpolateGoal(step.detail, record.goal),
        workspaceDir: record.workspaceDir,
        allowedTools: plan.allowedTools,
        // `DelegationSpec` forbids tier0; a read-only step is capped at tier1
        // while its allow-list is still exactly the read family.
        maxRiskTier: plan.maxRiskTier === 'tier0' ? 'tier1' : plan.maxRiskTier,
      })
      childTaskId = child.taskId
    } finally {
      this.pendingChildren.delete(record.parentTaskId)
    }
    state.childTaskId = childTaskId
    this.touch(record)
    await this.append(record, 'runbook.step.delegated', {
      phaseId: phase.id,
      stepId: step.id,
      roleId: role.id,
      roleName: role.name,
      childTaskId,
      allowedTools: plan.allowedTools.length,
      maxRiskTier: plan.maxRiskTier,
    })

    let result = await this.runtime.runTask(childTaskId)
    while (result.status === 'waiting_approval') {
      record.status = 'waiting_approval'
      record.pendingApproval = { phaseId: phase.id, stepId: step.id, childTaskId }
      this.touch(record)
      await this.transitionParent(record, 'waiting_approval')
      await this.append(record, 'runbook.step.awaiting_approval', {
        phaseId: phase.id,
        stepId: step.id,
        childTaskId,
      })
      await this.waitForResume(record)
      if (record.cancelled) return
      record.status = 'running'
      record.pendingApproval = undefined
      this.touch(record)
      await this.transitionParent(record, 'running')
      result = await this.runtime.runTask(childTaskId)
    }

    // `cancel` marked this run and this step; do not report the stopped child as a failure.
    if (record.cancelled) return

    if (result.status !== 'done') {
      const reason = result.error?.message ?? result.status
      state.status = 'failed'
      state.error = reason
      throw new Error(`Step ${step.id} (${role.name}) ${result.status}: ${reason}`)
    }
    state.status = 'done'
    this.touch(record)
    await this.syncTodos(record)
  }

  private async awaitCheckpoint(record: RunbookRecord, phase: RunbookPhase): Promise<boolean> {
    record.status = 'awaiting_checkpoint'
    record.pendingCheckpoint = { phaseId: phase.id, askedAt: this.now() }
    record.phaseStatus.set(phase.id, 'awaiting_checkpoint')
    this.touch(record)
    await this.syncTodos(record)
    await this.transitionParent(record, 'paused')
    await this.append(record, 'runbook.checkpoint.awaiting', {
      phaseId: phase.id,
      title: phase.title,
      summary: phase.summary,
    })
    const approved = await new Promise<boolean>((resolve) => {
      record.decide = resolve
    })
    record.decide = undefined
    record.pendingCheckpoint = undefined
    if (approved) await this.transitionParent(record, 'running')
    return approved
  }

  private async waitForResume(record: RunbookRecord): Promise<void> {
    await new Promise<void>((resolve) => {
      record.resume = resolve
    })
    record.resume = undefined
  }

  private async syncTodos(record: RunbookRecord): Promise<void> {
    const todos = record.definition.phases.flatMap((phase) =>
      phase.steps.map((step) => {
        const state = record.steps.get(stepKey(phase, step))
        const status =
          state?.status === 'done'
            ? ('done' as const)
            : state?.status === 'running'
              ? ('in_progress' as const)
              : state?.status === 'failed' || state?.status === 'cancelled'
                ? ('skipped' as const)
                : ('pending' as const)
        return {
          id: stepKey(phase, step),
          title: `${phase.title}: ${step.title}`,
          detail: interpolateGoal(step.detail, record.goal),
          status,
          tools: [...step.toolNeeds],
        }
      }),
    )
    await this.runtime.setTodos(record.parentTaskId, todos)
  }

  private async transitionParent(
    record: RunbookRecord,
    to: 'running' | 'waiting_approval' | 'paused' | 'done' | 'failed' | 'cancelled',
  ): Promise<void> {
    const task = await this.runtime.getTask(record.parentTaskId)
    if (task === null || task.state === to) return
    if (task.state === 'done' || task.state === 'cancelled') return
    await this.runtime.transition(record.parentTaskId, to)
  }

  private async append(record: RunbookRecord, type: string, payload: unknown): Promise<void> {
    await this.runtime.appendEvent(record.parentTaskId, type, payload)
  }

  private touch(record: RunbookRecord): void {
    record.updatedAt = this.now()
  }

  private requireRun(accountId: string, runId: string): RunbookRecord {
    const record = this.runs.get(runId)
    if (record === undefined || record.accountId !== accountId) {
      throw notFound('unknown_runbook_run', 'That runbook run does not exist.')
    }
    return record
  }

  private view(record: RunbookRecord): RunbookRunView {
    return {
      runId: record.runId,
      runbookId: record.definition.id,
      runbookName: record.definition.name,
      goal: record.goal,
      botId: record.botId,
      workspaceDir: record.workspaceDir,
      parentTaskId: record.parentTaskId,
      status: record.status,
      ...(record.currentPhaseId === undefined ? {} : { currentPhaseId: record.currentPhaseId }),
      ...(record.pendingCheckpoint === undefined
        ? {}
        : { pendingCheckpoint: { ...record.pendingCheckpoint } }),
      ...(record.pendingApproval === undefined
        ? {}
        : { pendingApproval: { ...record.pendingApproval } }),
      ...(record.error === undefined ? {} : { error: record.error }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      phases: record.definition.phases.map((phase) => ({
        id: phase.id,
        title: phase.title,
        summary: phase.summary,
        checkpoint: true as const,
        status: record.phaseStatus.get(phase.id) ?? 'pending',
        steps: phase.steps.map((step) => {
          const plan = record.planByStep.get(step.id)
          const state = record.steps.get(stepKey(phase, step))
          return {
            id: step.id,
            title: step.title,
            detail: interpolateGoal(step.detail, record.goal),
            roleId: step.roleId,
            roleName: plan?.roleName ?? step.roleId,
            toolNeeds: [...step.toolNeeds],
            permissionLevel: plan?.permissionLevel ?? 'read_only',
            maxRiskTier: plan?.maxRiskTier ?? 'tier1',
            allowedTools: plan?.allowedTools ?? [],
            status: state?.status ?? 'pending',
            ...(state?.childTaskId === undefined ? {} : { childTaskId: state.childTaskId }),
            ...(state?.error === undefined ? {} : { error: state.error }),
          }
        }),
      })),
    }
  }
}
