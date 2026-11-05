import { describe, expect, test } from 'bun:test'
import { InMemoryPermission } from '@h1bot/contracts'
import { BUILTIN_INTEGRATIONS } from '../src/integrations.js'
import { InMemoryMcpTransport } from '../src/mcp.js'
import { BUILTIN_TEMPLATES } from '../src/templates.js'
import type { AgentInput, McpRequest, ToolAdapter, WorkflowInput } from '../src/types.js'
import {
  ACCOUNT,
  BOT,
  NOW,
  OTHER_ACCOUNT,
  RUNNER,
  harness,
} from './helpers.js'

function workflowInput(overrides: Partial<WorkflowInput> = {}): WorkflowInput {
  return {
    name: 'Flow',
    accountId: ACCOUNT,
    runner: RUNNER,
    steps: [
      { kind: 'action', action: { type: 'set_variable', name: 'greeting', value: 'hi' } },
    ],
    ...overrides,
  }
}

function agentInput(overrides: Partial<AgentInput> = {}): AgentInput {
  return {
    name: 'Alpha',
    accountId: ACCOUNT,
    goalTemplate: 'Research {{topic}}',
    runner: RUNNER,
    plan: [{ title: 'Search {{topic}}' }],
    ...overrides,
  }
}

describe('AutomationManager workflows', () => {
  test('runs a workflow on the durable runner and checkpoints every step', async () => {
    const h = harness()
    const workflow = h.manager.registerWorkflow(
      workflowInput({
        id: 'wf_flow',
        steps: [
          { kind: 'action', action: { type: 'set_variable', name: 'greeting', value: 'hi' } },
          { kind: 'action', action: { type: 'run_task', goal: 'Do {{variables.greeting}}' } },
          { kind: 'action', action: { type: 'notify', channel: 'slack', message: 'done' } },
        ],
      }),
    )
    expect(workflow.id).toBe('wf_flow')

    const result = await h.manager.runWorkflow({ workflowId: 'wf_flow', input: { name: 'Ada' } })
    expect(result.status).toBe('done')
    expect(result.steps).toBe(3)
    expect(result.variables.greeting).toBe('hi')
    expect((await h.runtime.getTask(result.taskId))?.state).toBe('done')

    const tasks = await h.runtime.listTasks()
    expect(tasks.some((task) => task.goal === 'Do hi')).toBe(true)

    const history = await h.runtime.history(result.taskId)
    const checkpoints = history.filter((event) => event.type === 'checkpoint.saved')
    expect(checkpoints.length).toBeGreaterThanOrEqual(3)
    expect(h.events.list().map((event) => event.type)).toContain('automation.workflow.started')
    expect(h.events.list().map((event) => event.type)).toContain('automation.workflow.done')
    expect(h.notifier.messages).toEqual([{ channel: 'slack', message: 'done' }])
  })

  test('renders a template inside a run_task action', async () => {
    const h = harness({ templates: BUILTIN_TEMPLATES })
    h.manager.registerWorkflow(
      workflowInput({
        id: 'wf_template',
        steps: [
          {
            kind: 'action',
            action: {
              type: 'run_task',
              templateId: 'meeting-notes-to-actions',
              parameters: { notes: 'Ship the release' },
            },
          },
        ],
      }),
    )
    const result = await h.manager.runWorkflow({ workflowId: 'wf_template' })
    expect(result.status).toBe('done')
    const tasks = await h.runtime.listTasks()
    const child = tasks.find((task) => task.goal.includes('Ship the release'))
    expect(child).toBeDefined()
  })

  test('rejects disabled, unknown and cross-account workflows', async () => {
    const h = harness()
    h.manager.registerWorkflow(workflowInput({ id: 'wf_off', enabled: false }))
    h.manager.registerWorkflow(workflowInput({ id: 'wf_on' }))

    await expect(h.manager.runWorkflow({ workflowId: 'wf_off' })).rejects.toMatchObject({
      code: 'workflow_disabled',
    })
    await expect(h.manager.runWorkflow({ workflowId: 'nope' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      h.manager.runWorkflow({ workflowId: 'wf_on', accountId: OTHER_ACCOUNT }),
    ).rejects.toMatchObject({ code: 'invalid_definition' })
  })

  test('returns the existing run for a repeated idempotency key', async () => {
    const h = harness()
    h.manager.registerWorkflow(workflowInput({ id: 'wf_once' }))
    const first = await h.manager.runWorkflow({ workflowId: 'wf_once', idempotencyKey: 'same' })
    const second = await h.manager.runWorkflow({ workflowId: 'wf_once', idempotencyKey: 'same' })
    expect(second.taskId).toBe(first.taskId)
    expect(second.status).toBe('done')
    expect(second.steps).toBe(0)
    expect(second.error).toBeUndefined()
  })

  test('turns a failed step into a failed run and task', async () => {
    const h = harness()
    h.manager.registerWorkflow(
      workflowInput({
        id: 'wf_fail',
        steps: [{ kind: 'action', action: { type: 'call_tool', tool: 'unknown-tool' } }],
      }),
    )
    const result = await h.manager.runWorkflow({ workflowId: 'wf_fail' })
    expect(result.status).toBe('failed')
    expect(result.error?.code).toBe('tool_unavailable')
    expect((await h.runtime.getTask(result.taskId))?.state).toBe('failed')
    expect(h.events.list().map((event) => event.type)).toContain('automation.workflow.failed')
  })

  test('lists workflows only for an entitled account', async () => {
    const h = harness()
    h.manager.registerWorkflow(workflowInput({ id: 'wf_list' }))
    await expect(h.manager.listWorkflows(ACCOUNT)).resolves.toHaveLength(1)
    // Accounts without their own entitlement fail closed rather than leaking another account's list.
    await expect(h.manager.listWorkflows(OTHER_ACCOUNT)).rejects.toMatchObject({ code: 'entitlement_missing' })

    h.entitlement.seed(makeFreeEntitlement())
    await expect(h.manager.listWorkflows(ACCOUNT)).rejects.toMatchObject({ code: 'automation_not_entitled' })
  })
})

describe('AutomationManager agents and delegation', () => {
  test('plans and starts an agent task', async () => {
    const h = harness()
    h.manager.registerAgent(agentInput({ id: 'agent_a' }))
    const plan = await h.manager.planAgent('agent_a', { topic: 'corals' })
    expect(plan.goal).toBe('Research corals')

    const run = await h.manager.runAgent('agent_a', { topic: 'corals' }, { idempotencyKey: 'once' })
    expect(run.plan.goal).toBe('Research corals')
    const task = await h.runtime.getTask(run.taskId)
    expect(task?.state).toBe('running')
    expect(task?.goal).toBe('Research corals')
    expect(await h.runtime.history(run.taskId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'checkpoint.saved' })]),
    )
    expect(h.manager.listAgents(ACCOUNT)).toHaveLength(1)
  })

  test('delegates to a same-bot agent when the flag is on', async () => {
    const h = harness({ flags: { delegation: true } })
    h.manager.registerAgent(agentInput({ id: 'agent_a' }))
    h.manager.registerAgent(
      agentInput({ id: 'agent_b', name: 'Beta', runner: { ...RUNNER, permissionLevel: 'read_only' } }),
    )

    const result = await h.manager.delegate({
      fromAgentId: 'agent_a',
      toAgentId: 'agent_b',
      goal: 'Summarise {{context.topic}}',
      context: { topic: 'corals' },
    })
    expect(result.review).toMatchObject({ allowed: true, requiresApproval: false, risk: 'low' })
    const child = await h.runtime.getTask(result.taskId)
    expect(child?.goal).toBe('Summarise corals')
    expect(child?.permissionLevel).toBe('read_only')
  })

  test('requires and honours human approval for a cross-bot delegation', async () => {
    let decisions = 0
    const approving = harness({
      flags: { delegation: true },
      permission: new InMemoryPermission({ autoDecide: () => {
        decisions += 1
        return 'approved'
      } }),
    })
    approving.manager.registerAgent(agentInput({ id: 'agent_a' }))
    approving.manager.registerAgent(
      agentInput({ id: 'agent_b', name: 'Beta', runner: { ...RUNNER, botId: 'bot_2', permissionLevel: 'read_only' } }),
    )
    const parent = await approving.manager.runAgent('agent_a', { topic: 'x' }, { idempotencyKey: 'parent' })
    const approved = await approving.manager.delegate({
      fromAgentId: 'agent_a',
      toAgentId: 'agent_b',
      goal: 'Do it',
      parentTaskId: parent.taskId,
    })
    expect(approved.review.requiresApproval).toBe(true)
    expect(decisions).toBe(1)

    const rejecting = harness({
      flags: { delegation: true },
      permission: new InMemoryPermission({ autoDecide: () => 'rejected' }),
    })
    rejecting.manager.registerAgent(agentInput({ id: 'agent_a' }))
    rejecting.manager.registerAgent(
      agentInput({ id: 'agent_b', name: 'Beta', runner: { ...RUNNER, botId: 'bot_2', permissionLevel: 'read_only' } }),
    )
    const parent2 = await rejecting.manager.runAgent('agent_a', { topic: 'x' }, { idempotencyKey: 'parent' })
    await expect(
      rejecting.manager.delegate({
        fromAgentId: 'agent_a',
        toAgentId: 'agent_b',
        goal: 'Do it',
        parentTaskId: parent2.taskId,
      }),
    ).rejects.toMatchObject({ code: 'delegation_denied' })
  })

  test('fails closed when approval is needed but no parent task is named', async () => {
    const h = harness({ flags: { delegation: true } })
    h.manager.registerAgent(agentInput({ id: 'agent_a' }))
    h.manager.registerAgent(
      agentInput({ id: 'agent_b', name: 'Beta', runner: { ...RUNNER, botId: 'bot_2', permissionLevel: 'read_only' } }),
    )
    await expect(
      h.manager.delegate({ fromAgentId: 'agent_a', toAgentId: 'agent_b', goal: 'Do it' }),
    ).rejects.toMatchObject({ code: 'delegation_approval_required' })
  })

  test('is disabled unless the delegation flag is on', async () => {
    const h = harness()
    h.manager.registerAgent(agentInput({ id: 'agent_a' }))
    h.manager.registerAgent(agentInput({ id: 'agent_b', name: 'Beta' }))
    await expect(
      h.manager.delegate({ fromAgentId: 'agent_a', toAgentId: 'agent_b', goal: 'Do it' }),
    ).rejects.toMatchObject({ code: 'feature_disabled' })
    expect(h.manager.reviewDelegationRequest({
      fromAgentId: 'agent_a',
      toAgentId: 'agent_b',
      goal: 'review only',
    }).allowed).toBe(true)
  })
})

describe('AutomationManager execution, MCP and integrations', () => {
  const echo: ToolAdapter = { name: 'echo', execute: async (input) => ({ echoed: input }) }

  test('executes a tool through the permission engine', async () => {
    const h = harness()
    h.manager.registerToolAdapter(echo)
    const context = { botId: BOT, taskId: 'task_1', workspaceDir: RUNNER.workspaceDir, permissionLevel: RUNNER.permissionLevel }
    await expect(
      h.manager.executeTool({ accountId: ACCOUNT, call: { name: 'echo', input: { a: 1 } }, context }),
    ).resolves.toEqual({ echoed: { a: 1 } })

    const denied = harness({ permission: new InMemoryPermission({ policy: () => 'deny' }) })
    denied.manager.registerToolAdapter(echo)
    await expect(
      denied.manager.executeTool({ accountId: ACCOUNT, call: { name: 'echo', input: {} }, context }),
    ).rejects.toMatchObject({ code: 'execution_denied' })
  })

  test('gates tools behind the entitlement', async () => {
    const h = harness({ entitlement: undefined })
    h.manager.registerToolAdapter(echo)
    await expect(
      h.manager.executeTool({
        accountId: ACCOUNT,
        call: { name: 'echo', input: {} },
        context: { botId: BOT, taskId: 'task_1', workspaceDir: 'D:/ws', permissionLevel: 'workspace_write' },
      }),
    ).rejects.toMatchObject({ code: 'entitlement_missing' })
  })

  test('adds an MCP server, exposes its tools and calls them', async () => {
    const h = harness()
    const transport = new InMemoryMcpTransport(async (request: McpRequest) => {
      if (request.method === 'initialize') {
        return { jsonrpc: '2.0', id: request.id ?? null, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'demo' }, capabilities: {} } }
      }
      if (request.method === 'tools/list') {
        return { jsonrpc: '2.0', id: request.id ?? null, result: { tools: [{ name: 'echo', description: 'Echo' }] } }
      }
      if (request.method === 'tools/call') {
        return { jsonrpc: '2.0', id: request.id ?? null, result: { content: [{ type: 'text', text: 'pong' }], isError: false } }
      }
      return { jsonrpc: '2.0', id: request.id ?? null, result: {} }
    })

    const tools = await h.manager.addMcpServer({ accountId: ACCOUNT, id: 'demo', transport })
    expect(tools.map((tool) => tool.name)).toEqual(['echo'])
    expect(h.manager.execution.has('mcp:demo/echo')).toBe(true)
    expect(await h.manager.listMcpServers(ACCOUNT)).toHaveLength(1)
    await expect(h.manager.callMcpTool(ACCOUNT, 'demo', 'echo', {})).resolves.toMatchObject({ isError: false })

    const host = await h.manager.createMcpHost({
      accountId: ACCOUNT,
      context: { botId: BOT, taskId: 'task_1', workspaceDir: 'D:/ws', permissionLevel: 'workspace_write' },
      tools: [{ name: 'remote_echo', description: 'Echo', adapter: 'mcp:demo/echo' }],
    })
    const response = await host.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'remote_echo', arguments: {} },
    })
    expect(response.result).toMatchObject({ isError: false })
  })

  test('gates MCP servers behind the integrations feature', async () => {
    const h = harness()
    h.entitlement.seed(makeFreeEntitlement())
    const transport = new InMemoryMcpTransport(async (request) => ({
      jsonrpc: '2.0',
      id: request.id ?? null,
      result: {},
    }))
    await expect(h.manager.addMcpServer({ accountId: ACCOUNT, id: 'demo', transport })).rejects.toMatchObject({
      code: 'integrations_not_entitled',
    })
  })

  test('lists integrations and templates for a paid account', async () => {
    const h = harness({ integrations: BUILTIN_INTEGRATIONS, templates: BUILTIN_TEMPLATES })
    await expect(h.manager.listIntegrations(ACCOUNT)).resolves.toHaveLength(BUILTIN_INTEGRATIONS.length)
    expect(h.manager.listTemplates()).toHaveLength(BUILTIN_TEMPLATES.length)
    expect(h.manager.listTemplates('communication').length).toBeGreaterThan(0)
    expect(h.manager.renderTemplate('weekly-status-report', { project: 'H1BOT' }).goal).toContain('H1BOT')
    expect(() => h.manager.registerIntegration(BUILTIN_INTEGRATIONS[0]!)).toThrow(/already exists/)

    h.entitlement.seed(makeFreeEntitlement())
    await expect(h.manager.listIntegrations(ACCOUNT)).rejects.toMatchObject({
      code: 'integrations_not_entitled',
    })
  })
})

function makeFreeEntitlement() {
  return {
    accountId: ACCOUNT,
    plan: 'free' as const,
    status: 'active' as const,
    botLimit: 2,
    botsUsed: 0,
    deviceLimit: 2,
    trialEndsAt: null,
    periodEndsAt: null,
    features: { automation: false, integrations: false },
    updatedAt: NOW,
  }
}
