import { AutomationError } from './errors.js'
import { evaluateCondition, resolveValue } from './conditions.js'
import type {
  ActionStep,
  WorkflowRunContext,
  WorkflowRunResult,
  WorkflowStep,
} from './types.js'
import { stableStringify } from './util.js'

interface StepOutcome {
  readonly stop?: boolean
  readonly reason?: string
}

function typeName(value: unknown): string {
  if (Array.isArray(value)) return 'array'
  if (value === null) return 'null'
  return typeof value
}

/**
 * Deterministic workflow interpreter (X2).
 *
 * It supports conditions, branches, bounded loops and the action catalog. It
 * does not call models itself: tasks are created on the durable runner and tool
 * calls go through the execution engine. Every executed step writes a
 * checkpoint, so a crash can resume from the last completed step.
 */
export class WorkflowEngine {
  async run(context: WorkflowRunContext): Promise<WorkflowRunResult> {
    const definition = context.definition
    const maxSteps = definition.maxSteps ?? 200
    const variables = context.variables
    const scope: Record<string, unknown> = {
      trigger: context.input,
      input: context.input,
      workflow: { id: definition.id, name: definition.name, variables: definition.variables ?? {} },
      variables,
      last: undefined,
    }
    let steps = 0
    let output: unknown

    async function executeAction(step: ActionStep): Promise<StepOutcome> {
      const action = step.action
      switch (action.type) {
        case 'run_task': {
          const rendered =
            action.goal === undefined ? action : { ...action, goal: renderString(action.goal, scope) }
          const taskId = await context.runTask(rendered)
          if (action.useResultAs !== undefined) variables[action.useResultAs] = taskId
          output = { taskId }
          return {}
        }
        case 'call_tool': {
          const input = resolveValue(action.input ?? {}, scope)
          const result = await context.callTool(action.tool, input)
          if (action.useResultAs !== undefined) variables[action.useResultAs] = result
          output = result
          return {}
        }
        case 'delegate': {
          const rendered = { ...action, goal: renderString(action.goal, scope) }
          const taskId = await context.delegate(rendered)
          if (action.useResultAs !== undefined) variables[action.useResultAs] = taskId
          output = { taskId }
          return {}
        }
        case 'set_variable': {
          const value = resolveValue(action.value, scope)
          variables[action.name] = value
          output = value
          return {}
        }
        case 'emit': {
          const payload = resolveValue(action.payload, scope)
          context.emit(action.eventType, payload)
          output = { eventType: action.eventType }
          return {}
        }
        case 'notify': {
          const messageValue = resolveValue(action.message, scope)
          const message = typeof messageValue === 'string' ? messageValue : stableStringify(messageValue)
          await context.notify(action.channel, message)
          output = { channel: action.channel }
          return {}
        }
        case 'remember': {
          const value = resolveValue(action.value, scope)
          await context.remember(action.key, value, action.tags, action.scope ?? 'workflow')
          output = { key: action.key }
          return {}
        }
        case 'stop':
          output = { stopped: true }
          return { stop: true, ...(action.reason === undefined ? {} : { reason: action.reason }) }
        default:
          throw new AutomationError('invalid_definition', 'Unsupported workflow action')
      }
    }

    async function executeStep(step: WorkflowStep): Promise<StepOutcome> {
      switch (step.kind) {
        case 'action':
          return executeAction(step)
        case 'branch': {
          const list = evaluateCondition(step.condition, scope) ? step.then : (step.else ?? [])
          return executeList(list)
        }
        case 'loop': {
          const items = resolveValue(step.over, scope)
          if (!Array.isArray(items)) {
            throw new AutomationError(
              'invalid_definition',
              `Loop value must be an array, got ${typeName(items)}`,
              { workflowId: definition.id },
            )
          }
          const limit = step.maxIterations ?? 100
          if (items.length > limit) {
            throw new AutomationError(
              'loop_limit_exceeded',
              `Loop has ${items.length} items but the limit is ${limit}`,
            )
          }
          const itemVar = step.itemVar ?? 'item'
          const indexVar = step.indexVar ?? 'index'
          for (let index = 0; index < items.length; index += 1) {
            scope[itemVar] = items[index]
            scope[indexVar] = index
            const result = await executeList(step.body)
            if (result.stop === true) return result
          }
          return {}
        }
        default:
          throw new AutomationError('invalid_definition', 'Unsupported workflow step')
      }
    }

    async function executeList(list: readonly WorkflowStep[]): Promise<StepOutcome> {
      for (const step of list) {
        steps += 1
        if (steps > maxSteps) {
          throw new AutomationError('step_limit_exceeded', `Workflow exceeded its ${maxSteps} step limit`, {
            workflowId: definition.id,
          })
        }
        const result = await executeStep(step)
        if (output !== undefined) scope.last = output
        await context.checkpoint(steps, variables, output)
        if (result.stop === true) return result
      }
      return {}
    }

    try {
      const top = await executeList(definition.steps)
      return {
        workflowId: definition.id,
        taskId: context.taskId,
        runKey: context.runKey,
        status: top.stop === true ? 'stopped' : 'done',
        steps,
        variables: Object.freeze({ ...variables }),
        ...(output === undefined ? {} : { output }),
        ...(top.reason === undefined ? {} : { error: { code: 'stopped', message: top.reason } }),
      }
    } catch (error) {
      const mapped =
        error instanceof AutomationError
          ? { code: error.code, message: error.message }
          : { code: 'workflow_failed', message: error instanceof Error ? error.message : 'workflow failed' }
      return {
        workflowId: definition.id,
        taskId: context.taskId,
        runKey: context.runKey,
        status: 'failed',
        steps,
        variables: Object.freeze({ ...variables }),
        error: mapped,
      }
    }
  }
}

function renderString(template: string, scope: Readonly<Record<string, unknown>>): string {
  // Reuse the value resolver so `{{path}}` interpolation has one implementation.
  const resolved = resolveValue({ $template: template }, scope)
  return typeof resolved === 'string' ? resolved : stableStringify(resolved)
}

