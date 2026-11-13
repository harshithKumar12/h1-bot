import type {
  ApprovalResult,
  AutonomyLevel,
  PermissionContext,
  PermissionDecision,
  PermissionPort,
  PolicyContext,
  PolicyPort,
  StandingApprovalRef,
  ToolCall,
} from '@h1bot/contracts'
import type { ApprovalBroker } from './approvals.js'

export interface PolicyApprovalPermissionOptions {
  readonly policy: PolicyPort
  readonly approvals: ApprovalBroker
  /** Read on every evaluation so a change in the UI applies to the next call. */
  readonly autonomyFor: (botId: string) => AutonomyLevel
  /** Standing approvals the policy may rely on; read on every evaluation. */
  readonly standingApprovalsFor?: (botId: string) => readonly StandingApprovalRef[]
}

/**
 * The tiered policy stays authoritative; an Ask becomes a real human approval.
 *
 * The durable runner collects plan-level asks before a step (HX4) and mints a
 * single-use token when a tool is called through `invokeTool`. A tool the
 * vendored harness executes inside its own agent loop never passes through that
 * path, so the permission port is its only way to ask. The broker blocks only
 * that one tool call, publishes the request on the task, and moves the task to
 * `waiting_approval`; a decision resumes it. A crash loses the in-memory
 * promise, while the task itself stays durably `waiting_approval`.
 */
export class PolicyApprovalPermission implements PermissionPort {
  private readonly policy: PolicyPort
  private readonly approvals: ApprovalBroker
  private readonly autonomyFor: (botId: string) => AutonomyLevel
  private readonly standingApprovalsFor?: (botId: string) => readonly StandingApprovalRef[]

  constructor(options: PolicyApprovalPermissionOptions) {
    this.policy = options.policy
    this.approvals = options.approvals
    this.autonomyFor = options.autonomyFor
    this.standingApprovalsFor = options.standingApprovalsFor
  }

  async check(context: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    const verdict = await this.policy.evaluate(call, this.policyContext(context))
    if (verdict.decision === 'allow') return 'allow'
    if (verdict.decision === 'block') return 'deny'
    return 'ask'
  }

  async requestApproval(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
  ): Promise<ApprovalResult> {
    const verdict = await this.policy.evaluate(call, this.policyContext(context))
    // The policy can change between `check` and this call. A move to allow needs
    // no human, and a move to block is still refused rather than asked.
    if (verdict.decision === 'allow') {
      return { requestId: 'policy_allowed', outcome: 'approved', decidedAt: Date.now() }
    }
    if (verdict.decision === 'block') {
      return { requestId: 'policy_blocked', outcome: 'rejected', decidedAt: Date.now() }
    }
    return this.approvals.gate.request(context, call, verdict.request.reason || reason, {
      mandatory: verdict.request.mandatory,
    })
  }

  private policyContext(context: PermissionContext): PolicyContext {
    const standing = this.standingApprovalsFor?.(context.botId) ?? []
    return {
      botId: context.botId,
      taskId: context.taskId,
      workspaceDir: context.workspaceDir,
      permissionLevel: context.level,
      autonomy: this.autonomyFor(context.botId),
      ...(standing.length === 0 ? {} : { standingApprovals: standing }),
    }
  }
}
