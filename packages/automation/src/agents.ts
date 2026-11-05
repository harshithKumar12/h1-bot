import type { PermissionLevel } from '@h1bot/contracts'
import { AutomationError } from './errors.js'
import type {
  AgentDefinition,
  AgentPlan,
  DelegationPolicy,
  DelegationRequest,
  DelegationReview,
  ReviewRisk,
} from './types.js'
import { DEFAULT_DELEGATION_POLICY } from './types.js'
import { interpolate, isRecord } from './util.js'

const PERMISSION_RANK: Readonly<Record<PermissionLevel, number>> = Object.freeze({
  read_only: 0,
  workspace_write: 1,
  restricted_shell: 2,
})

/**
 * Planning is deliberately deterministic: the model does the reasoning during
 * the run, while automation owns the task frame (goal, standing instructions,
 * todo list and tool allow-list) that the durable runner then drives.
 */
export class AgentPlanner {
  plan(agent: AgentDefinition, input: Readonly<Record<string, unknown>> = {}): AgentPlan {
    const scope: Record<string, unknown> = { ...input, input, trigger: input }
    const goal = interpolate(agent.goalTemplate, scope)
    if (goal.includes('{{')) {
      throw new AutomationError('invalid_definition', 'Agent goal template has an unresolved placeholder', {
        agentId: agent.id,
      })
    }
    const planLines = agent.plan.map((step, index) => {
      const detail = step.detail === undefined ? '' : ` — ${interpolate(step.detail, scope)}`
      return `${index + 1}. ${interpolate(step.title, scope)}${detail}`
    })
    const instructions = [
      agent.instructions === undefined ? undefined : interpolate(agent.instructions, scope),
      'Plan:',
      ...planLines,
      'Work through the todo list. Stop and ask for approval before any consequential action.',
    ]
      .filter((line): line is string => line !== undefined)
      .join('\n')
    return Object.freeze({
      goal,
      instructions,
      todos: agent.plan.map((step) => ({
        title: interpolate(step.title, scope),
        ...(step.detail === undefined ? {} : { detail: interpolate(step.detail, scope) }),
      })),
      tools: agent.tools ?? [],
    })
  }
}

export interface DelegationReviewInput {
  readonly parent: AgentDefinition
  readonly target: AgentDefinition
  readonly request: DelegationRequest
  readonly policy?: DelegationPolicy
  readonly delegationsSoFar?: number
}

function riskFor(requiresApproval: boolean, crossBot: boolean, deep: boolean): ReviewRisk {
  if (requiresApproval && deep) return 'critical'
  if (requiresApproval) return 'high'
  if (crossBot || deep) return 'medium'
  return 'low'
}

/**
 * P16: the safety review that runs before one bot may hand work to another.
 * It denies cycles, self-delegation, cross-account hand-offs, depth/limit
 * violations, blocked targets and permission escalation. Anything risky is
 * escalated to a human instead of being silently allowed.
 */
export function reviewDelegation(input: DelegationReviewInput): DelegationReview {
  const policy = input.policy ?? DEFAULT_DELEGATION_POLICY
  const { parent, target, request } = input
  const reasons: string[] = []
  const depth = request.depth ?? 1
  const ancestry = request.ancestry ?? []
  const requested = request.requestedPermission ?? target.runner.permissionLevel
  const parentRank = PERMISSION_RANK[parent.runner.permissionLevel]
  const requestedRank = PERMISSION_RANK[requested]
  const escalation = requestedRank > parentRank
  const crossBot = parent.runner.botId !== target.runner.botId
  const deep = depth > 1
  const effectivePermission: PermissionLevel = escalation ? parent.runner.permissionLevel : requested

  const deny = (reason: string): DelegationReview => {
    reasons.push(reason)
    return {
      allowed: false,
      requiresApproval: false,
      risk: 'critical',
      reasons: Object.freeze([...reasons]),
      effectivePermission,
    }
  }

  if (parent.id === target.id) return deny('self_delegation')
  if (ancestry.includes(target.id)) return deny('delegation_cycle')
  if (parent.accountId !== target.accountId) return deny('cross_account')
  if (depth < 1) return deny('invalid_depth')
  if (depth > policy.maxDepth) return deny('depth_exceeded')
  if (policy.denyPermissionEscalation && escalation) return deny('permission_escalation')
  if (parent.allowedDelegateAgentIds !== undefined && !parent.allowedDelegateAgentIds.includes(target.id)) {
    return deny('target_not_allowed')
  }
  const perAgentLimit = Math.min(
    parent.maxDelegations ?? policy.maxDelegationsPerAgent,
    policy.maxDelegationsPerAgent,
  )
  if ((input.delegationsSoFar ?? 0) >= perAgentLimit) return deny('delegation_limit')

  const needsHuman =
    (crossBot && policy.requireApprovalForCrossBot) ||
    requested === 'restricted_shell' ||
    deep ||
    target.runner.permissionLevel === 'restricted_shell'
  if (crossBot) reasons.push('cross_bot')
  if (deep) reasons.push('deep_delegation')
  if (requested === 'restricted_shell' || target.runner.permissionLevel === 'restricted_shell') {
    reasons.push('restricted_shell')
  }
  if (needsHuman) reasons.push('human_approval_required')
  if (reasons.length === 0) reasons.push('same_bot_low_risk')

  return {
    allowed: true,
    requiresApproval: needsHuman,
    risk: riskFor(needsHuman, crossBot, deep),
    reasons: Object.freeze(reasons),
    effectivePermission,
  }
}

/**
 * Per-agent delegation counters for one automation run. They are in-memory on
 * purpose: the durable record is the child task's `parentId`, which survives a
 * restart even if a counter resets.
 */
export class DelegationCounter {
  private readonly counts = new Map<string, number>()

  private key(agentId: string, parentTaskId?: string): string {
    return `${agentId}|${parentTaskId ?? 'root'}`
  }

  count(agentId: string, parentTaskId?: string): number {
    return this.counts.get(this.key(agentId, parentTaskId)) ?? 0
  }

  increment(agentId: string, parentTaskId?: string): number {
    const key = this.key(agentId, parentTaskId)
    const next = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, next)
    return next
  }

  reset(): void {
    this.counts.clear()
  }
}

/** Fill `{{path}}` tokens in delegated goals from the parent run context. */
export function renderDelegationGoal(goal: string, context: unknown): string {
  const scope = isRecord(context) ? { ...context, context } : { context }
  return interpolate(goal, scope)
}

/** Guard for adapter input that is expected to be an object. */
export function readDelegationContext(request: DelegationRequest): Record<string, unknown> {
  if (request.context === undefined) return {}
  return isRecord(request.context) ? request.context : { value: request.context }
}
