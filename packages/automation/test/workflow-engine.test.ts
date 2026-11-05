import { describe, expect, test } from 'bun:test'
import { AutomationError } from '../src/errors.js'
import { normalizeWorkflow } from '../src/registry.js'
import type { WorkflowDefinition, WorkflowInput, WorkflowRunContext } from '../src/types.js'
import { WorkflowEngine } from '../src/workflow-engine.js'
import { ACCOUNT, NOW, RUNNER } from './helpers.js'

interface Calls {
  tools: { tool: string; input: unknown }[]
  tasks: unknown[]
  delegates: unknown[]
  notifies: { channel: string; message: string }[]
  remembers: { key: string; value: unknown; tags: readonly string[] | undefined; scope: string }[]
  emits: { eventType: string; payload: unknown }[]
  checkpoints: { step: number; variables: Record<string, unknown>; output: unknown }[]
}

function definition(overrides: Partial<WorkflowInput> = {}): WorkflowDefinition {
  return normalizeWorkflow(
    {
      id: 'wf_engine',
      name: 'Engine test',
      accountId: ACCOUNT,
      runner: RUNNER,
      agentId: 'agent_1',
      steps: [{ kind: 'action', action: { type: 'emit', eventType: 'start' } }],
      ...overrides,
    },
    NOW,
  )
}

function makeContext(
  workflow: WorkflowDefinition,
  input: Record<string, unknown> = { name: 'Ada', items: ['a', 'b'] },
): { context: WorkflowRunContext; calls: Calls } {
  const calls: Calls = {
    tools: [],
    tasks: [],
    delegates: [],
    notifies: [],
    remembers: [],
    emits: [],
    checkpoints: [],
  }
  const context: WorkflowRunContext = {
    definition: workflow,
    runKey: 'run_1',
    taskId: 'task_1',
    input,
    variables: { ...workflow.variables },
    callTool: async (tool, toolInput) => {
      calls.tools.push({ tool, input: toolInput })
      return { echoed: toolInput }
    },
    runTask: async (action) => {
      calls.tasks.push(action)
      return 'task_child'
    },
    delegate: async (action) => {
      calls.delegates.push(action)
      return 'task_delegate'
    },
    notify: async (channel, message) => {
      calls.notifies.push({ channel, message })
    },
    remember: async (key, value, tags, scope) => {
      calls.remembers.push({ key, value, tags, scope })
    },
    emit: (eventType, payload) => {
      calls.emits.push({ eventType, payload })
    },
    checkpoint: async (step, variables, output) => {
      calls.checkpoints.push({ step, variables: { ...variables }, output })
    },
  }
  return { context, calls }
}

const engine = new WorkflowEngine()

describe('WorkflowEngine actions', () => {
  test('executes the full action catalog and records each step', async () => {
    const workflow = definition({
      steps: [
        {
          kind: 'action',
          action: { type: 'set_variable', name: 'greeting', value: { $template: 'hi {{trigger.name}}' } },
        },
        {
          kind: 'action',
          action: {
            type: 'call_tool',
            tool: 'echo',
            input: { who: { $ref: 'trigger.name' } },
            useResultAs: 'toolResult',
          },
        },
        {
          kind: 'action',
          action: { type: 'run_task', goal: 'Do {{variables.greeting}}', useResultAs: 'task' },
        },
        {
          kind: 'action',
          action: { type: 'delegate', agentId: 'agent_2', goal: 'Help {{trigger.name}}', useResultAs: 'delegated' },
        },
        {
          kind: 'action',
          action: { type: 'notify', channel: 'slack', message: { $template: 'done {{trigger.name}}' } },
        },
        {
          kind: 'action',
          action: { type: 'remember', key: 'note', value: { a: 1 }, tags: ['t'], scope: 'account' },
        },
        { kind: 'action', action: { type: 'emit', eventType: 'custom', payload: { $ref: 'trigger.name' } } },
      ],
    })
    const { context, calls } = makeContext(workflow)
    const result = await engine.run(context)

    expect(result.status).toBe('done')
    expect(result.steps).toBe(7)
    expect(result.workflowId).toBe('wf_engine')
    expect(result.runKey).toBe('run_1')
    expect(result.variables.greeting).toBe('hi Ada')
    expect(result.variables.toolResult).toEqual({ echoed: { who: 'Ada' } })
    expect(result.variables.task).toBe('task_child')
    expect(result.variables.delegated).toBe('task_delegate')
    expect(result.output).toEqual({ eventType: 'custom' })
    expect(calls.tools).toEqual([{ tool: 'echo', input: { who: 'Ada' } }])
    expect(calls.tasks).toEqual([
      { type: 'run_task', goal: 'Do hi Ada', useResultAs: 'task' },
    ])
    expect(calls.delegates).toEqual([
      { type: 'delegate', agentId: 'agent_2', goal: 'Help Ada', useResultAs: 'delegated' },
    ])
    expect(calls.notifies).toEqual([{ channel: 'slack', message: 'done Ada' }])
    expect(calls.remembers).toEqual([{ key: 'note', value: { a: 1 }, tags: ['t'], scope: 'account' }])
    expect(calls.emits).toEqual([{ eventType: 'custom', payload: 'Ada' }])
    expect(calls.checkpoints).toHaveLength(7)
    expect(calls.checkpoints.at(-1)?.step).toBe(7)
  })

  test('follows a branch and its else arm', async () => {
    const workflow = definition({
      steps: [
        {
          kind: 'branch',
          condition: { op: 'eq', left: { $ref: 'trigger.mode' }, right: 'on' },
          // eslint-disable-next-line unicorn/no-thenable -- `then` is the workflow DSL field name.
          then: [{ kind: 'action', action: { type: 'set_variable', name: 'path', value: 'then' } }],
          else: [{ kind: 'action', action: { type: 'set_variable', name: 'path', value: 'else' } }],
        },
      ],
    })

    const on = await engine.run(makeContext(workflow, { mode: 'on' }).context)
    expect(on.variables.path).toBe('then')
    expect(on.steps).toBe(2)

    const off = await engine.run(makeContext(workflow, { mode: 'off' }).context)
    expect(off.variables.path).toBe('else')
  })

  test('iterates arrays with item and index variables', async () => {
    const workflow = definition({
      steps: [
        {
          kind: 'loop',
          over: { $ref: 'trigger.items' },
          itemVar: 'entry',
          indexVar: 'position',
          body: [
            {
              kind: 'action',
              action: { type: 'set_variable', name: 'last', value: { $template: '{{position}}:{{entry}}' } },
            },
          ],
        },
      ],
    })
    const result = await engine.run(makeContext(workflow, { items: ['a', 'b', 'c'] }).context)
    expect(result.status).toBe('done')
    expect(result.variables.last).toBe('2:c')
    expect(result.steps).toBe(4) // the loop itself plus three body steps
  })

  test('stop ends the run with a reason', async () => {
    const workflow = definition({
      steps: [
        { kind: 'action', action: { type: 'set_variable', name: 'a', value: 1 } },
        { kind: 'action', action: { type: 'stop', reason: 'nothing else to do' } },
        { kind: 'action', action: { type: 'set_variable', name: 'b', value: 2 } },
      ],
    })
    const result = await engine.run(makeContext(workflow).context)
    expect(result.status).toBe('stopped')
    expect(result.steps).toBe(2)
    expect(result.error).toEqual({ code: 'stopped', message: 'nothing else to do' })
    expect(result.variables.b).toBeUndefined()
  })
})

describe('WorkflowEngine failures', () => {
  test('maps an AutomationError to a failed result', async () => {
    const failing = definition({
      steps: [{ kind: 'action', action: { type: 'call_tool', tool: 'x' } }],
    })
    const { context } = makeContext(failing)
    context.callTool = async () => {
      throw new AutomationError('tool_failed', 'nope')
    }
    const result = await engine.run(context)
    expect(result.status).toBe('failed')
    expect(result.error).toEqual({ code: 'tool_failed', message: 'nope' })
  })

  test('maps an unknown error to workflow_failed', async () => {
    const failing = definition({
      steps: [{ kind: 'action', action: { type: 'call_tool', tool: 'x' } }],
    })
    const { context } = makeContext(failing)
    context.callTool = async () => {
      throw new Error('kaboom')
    }
    const result = await engine.run(context)
    expect(result.status).toBe('failed')
    expect(result.error).toEqual({ code: 'workflow_failed', message: 'kaboom' })
  })

  test('rejects a loop over a non-array', async () => {
    const workflow = definition({
      steps: [{ kind: 'loop', over: { $ref: 'trigger.name' }, body: [{ kind: 'action', action: { type: 'stop' } }] }],
    })
    const result = await engine.run(makeContext(workflow, { name: 'not-an-array' }).context)
    expect(result.status).toBe('failed')
    expect(result.error?.code).toBe('invalid_definition')
    expect(result.error?.message).toContain('array')
  })

  test('enforces the loop iteration limit', async () => {
    const workflow = definition({
      steps: [
        {
          kind: 'loop',
          over: { $ref: 'trigger.items' },
          maxIterations: 2,
          body: [{ kind: 'action', action: { type: 'set_variable', name: 'x', value: 1 } }],
        },
      ],
    })
    const result = await engine.run(makeContext(workflow, { items: [1, 2, 3] }).context)
    expect(result.status).toBe('failed')
    expect(result.error?.code).toBe('loop_limit_exceeded')
  })

  test('enforces the runtime step budget', async () => {
    const workflow = definition({
      maxSteps: 3,
      steps: [
        {
          kind: 'loop',
          over: { $ref: 'trigger.items' },
          maxIterations: 10,
          body: [{ kind: 'action', action: { type: 'set_variable', name: 'x', value: 1 } }],
        },
      ],
    })
    const result = await engine.run(
      makeContext(workflow, { items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }).context,
    )
    expect(result.status).toBe('failed')
    expect(result.error?.code).toBe('step_limit_exceeded')
  })
})
