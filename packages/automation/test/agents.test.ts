import { describe, expect, test } from 'bun:test'
import {
  AgentPlanner,
  DelegationCounter,
  readDelegationContext,
  renderDelegationGoal,
  reviewDelegation,
} from '../src/agents.js'
import { normalizeAgent } from '../src/registry.js'
import type { AgentDefinition, AgentInput, DelegationPolicy } from '../src/types.js'
import { DEFAULT_DELEGATION_POLICY } from '../src/types.js'
import { ACCOUNT, NOW, OTHER_ACCOUNT, RUNNER } from './helpers.js'

const planner = new AgentPlanner()

function agent(overrides: Partial<AgentInput> = {}): AgentDefinition {
  return normalizeAgent(
    {
      id: 'agent_a',
      name: 'Alpha',
      accountId: ACCOUNT,
      goalTemplate: 'Research {{topic}}',
      instructions: 'Be careful.',
      runner: RUNNER,
      plan: [{ title: 'Search for {{topic}}' }, { title: 'Summarise', detail: 'Cover {{topic}}' }],
      ...overrides,
    },
    NOW,
  )
}

const parent = agent()
const target = agent({
  id: 'agent_b',
  name: 'Beta',
  runner: { ...RUNNER, botId: 'bot_2', permissionLevel: 'read_only' },
})

describe('AgentPlanner', () => {
  test('renders the goal, plan and instructions', () => {
    const plan = planner.plan(parent, { topic: 'coral reefs' })
    expect(plan.goal).toBe('Research coral reefs')
    expect(plan.todos).toEqual([
      { title: 'Search for coral reefs' },
      { title: 'Summarise', detail: 'Cover coral reefs' },
    ])
    expect(plan.instructions).toContain('Be careful.')
    expect(plan.instructions).toContain('1. Search for coral reefs')
    expect(plan.instructions).toContain('2. Summarise — Cover coral reefs')
    expect(plan.instructions).toContain('Work through the todo list')
    expect(plan.tools).toEqual([])
    expect(Object.isFrozen(plan)).toBe(true)
  })

  test('exposes the agent tool allow-list', () => {
    const plan = planner.plan(agent({ tools: ['browser', 'api'] }), { topic: 'x' })
    expect(plan.tools).toEqual(['browser', 'api'])
  })

  test('fails when a placeholder cannot be resolved', () => {
    expect(() => planner.plan(agent({ goalTemplate: 'Hello {{missing}}' }), {})).toThrow(/unresolved placeholder/)
  })
})

describe('delegation review', () => {
  function review(
    request: Partial<Parameters<typeof reviewDelegation>[0]['request']> = {},
    options: {
      from?: AgentDefinition
      to?: AgentDefinition
      policy?: DelegationPolicy
      delegationsSoFar?: number
    } = {},
  ) {
    return reviewDelegation({
      parent: options.from ?? parent,
      target: options.to ?? target,
      request: {
        fromAgentId: (options.from ?? parent).id,
        toAgentId: (options.to ?? target).id,
        goal: 'Do the thing',
        ...request,
      },
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.delegationsSoFar === undefined ? {} : { delegationsSoFar: options.delegationsSoFar }),
    })
  }

  const sameBot = agent({
    id: 'agent_c',
    name: 'Gamma',
    runner: { ...RUNNER, permissionLevel: 'read_only' },
  })

  test('allows a low-risk same-bot delegation without approval', () => {
    const result = review({}, { to: sameBot })
    expect(result).toMatchObject({
      allowed: true,
      requiresApproval: false,
      risk: 'low',
      effectivePermission: 'read_only',
    })
    expect(result.reasons).toEqual(['same_bot_low_risk'])
  })

  test('denies self delegation and cycles', () => {
    expect(review({}, { from: parent, to: parent }).reasons).toContain('self_delegation')
    expect(review({ ancestry: ['agent_a', 'agent_b'] }).reasons).toContain('delegation_cycle')
  })

  test('denies cross-account delegation', () => {
    const otherAccount = agent({ id: 'agent_x', name: 'Other', accountId: OTHER_ACCOUNT })
    const result = review({}, { to: otherAccount })
    expect(result.allowed).toBe(false)
    expect(result.reasons).toContain('cross_account')
  })

  test('denies invalid and excessive depth', () => {
    expect(review({ depth: 0 }).reasons).toContain('invalid_depth')
    expect(review({ depth: DEFAULT_DELEGATION_POLICY.maxDepth + 1 }).reasons).toContain('depth_exceeded')
  })

  test('denies permission escalation by default', () => {
    const privileged = agent({
      id: 'agent_shell',
      name: 'Shell',
      runner: { ...RUNNER, permissionLevel: 'restricted_shell' },
    })
    const result = review({ requestedPermission: 'restricted_shell' }, { to: privileged })
    expect(result.allowed).toBe(false)
    expect(result.reasons).toContain('permission_escalation')
  })

  test('can clamp instead of denying escalation', () => {
    const privileged = agent({
      id: 'agent_shell',
      name: 'Shell',
      runner: { ...RUNNER, permissionLevel: 'restricted_shell' },
    })
    const result = review(
      { requestedPermission: 'restricted_shell' },
      {
        to: privileged,
        policy: { ...DEFAULT_DELEGATION_POLICY, denyPermissionEscalation: false },
      },
    )
    expect(result.allowed).toBe(true)
    expect(result.effectivePermission).toBe('workspace_write')
    expect(result.requiresApproval).toBe(true)
  })

  test('denies targets outside the allow-list', () => {
    const restricted = agent({ id: 'agent_a', name: 'Alpha', allowedDelegateAgentIds: ['agent_z'] })
    const result = review({}, { from: restricted })
    expect(result.allowed).toBe(false)
    expect(result.reasons).toContain('target_not_allowed')
  })

  test('denies after the per-agent limit', () => {
    expect(review({}, { delegationsSoFar: 5 }).reasons).toContain('delegation_limit')
    const limited = agent({ id: 'agent_a', name: 'Alpha', maxDelegations: 1 })
    expect(review({}, { from: limited, delegationsSoFar: 1 }).reasons).toContain('delegation_limit')
  })

  test('escalates cross-bot delegation to a human', () => {
    const result = review()
    expect(result).toMatchObject({ allowed: true, requiresApproval: true, risk: 'high' })
    expect(result.reasons).toContain('cross_bot')
    expect(result.reasons).toContain('human_approval_required')
  })

  test('escalates deep delegation to a human', () => {
    const result = review({ depth: 2 }, { to: sameBot })
    expect(result).toMatchObject({ allowed: true, requiresApproval: true, risk: 'critical' })
    expect(result.reasons).toContain('deep_delegation')
  })

  test('escalates restricted shell targets', () => {
    const privileged = agent({
      id: 'agent_shell',
      name: 'Shell',
      runner: { ...RUNNER, botId: 'bot_2', permissionLevel: 'restricted_shell' },
    })
    const result = review({ requestedPermission: 'workspace_write' }, { to: privileged })
    expect(result.requiresApproval).toBe(true)
    expect(result.reasons).toContain('restricted_shell')
  })

  test('can disable cross-bot approval', () => {
    const result = review(
      {},
      { policy: { ...DEFAULT_DELEGATION_POLICY, requireApprovalForCrossBot: false } },
    )
    expect(result.allowed).toBe(true)
    expect(result.requiresApproval).toBe(false)
    expect(result.reasons).toContain('cross_bot')
  })
})

describe('delegation helpers', () => {
  test('DelegationCounter is scoped by agent and parent task', () => {
    const counter = new DelegationCounter()
    expect(counter.count('agent_a')).toBe(0)
    expect(counter.increment('agent_a')).toBe(1)
    expect(counter.increment('agent_a')).toBe(2)
    expect(counter.count('agent_a')).toBe(2)
    expect(counter.increment('agent_a', 'task_1')).toBe(1)
    expect(counter.count('agent_a', 'task_1')).toBe(1)
    expect(counter.count('agent_b')).toBe(0)
    counter.reset()
    expect(counter.count('agent_a')).toBe(0)
  })

  test('renderDelegationGoal and readDelegationContext', () => {
    expect(renderDelegationGoal('Hi {{name}}', { name: 'Ada' })).toBe('Hi Ada')
    expect(renderDelegationGoal('Hi {{context.name}}', { name: 'Ada' })).toBe('Hi Ada')
    expect(readDelegationContext({ fromAgentId: 'a', toAgentId: 'b', goal: 'g' })).toEqual({})
    expect(readDelegationContext({ fromAgentId: 'a', toAgentId: 'b', goal: 'g', context: { x: 1 } })).toEqual({
      x: 1,
    })
    expect(readDelegationContext({ fromAgentId: 'a', toAgentId: 'b', goal: 'g', context: 'raw' })).toEqual({
      value: 'raw',
    })
  })
})
