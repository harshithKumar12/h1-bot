import { FatalError } from '@h1bot/contracts'
import type {
  ApprovalResult,
  AutonomyLevel,
  PermissionContext,
  PermissionDecision,
  PermissionPort,
  PolicyPort,
  StandingApprovalRef,
  ToolCall,
} from '@h1bot/contracts'

export interface PolicyPermissionGateOptions {
  readonly policy: PolicyPort
  /** Read on every evaluation so a change in the UI applies to the next call. */
  readonly autonomyFor: (botId: string) => AutonomyLevel
  /** Standing approvals the policy may rely on; read on every evaluation. */
  readonly standingApprovalsFor?: (botId: string) => readonly StandingApprovalRef[]
}

/**
 * F1/F4: a `PermissionPort` that answers from the `PolicyPort`.
 *
 * The vendored harness runs its own tool calls and asks a `PermissionPort`
 * whether each one may proceed. Without this bridge that gate answered from the
 * legacy permission matrix while the durable runner used the tiered policy, so
 * the two could disagree about the same call. Both now read one policy, one
 * autonomy ladder and one set of standing approvals.
 *
 * An Ask never waits here. The durable runner collects asks once at task start
 * (pre-flight, HX4) and stores them; a tool that reaches an unanswered ask
 * inside the agent loop fails closed with the policy's reason, so no promise,
 * socket or thread is ever held for a human.
 */
export class PolicyPermissionGate implements PermissionPort {
  private readonly policy: PolicyPort
  private readonly autonomyFor: (botId: string) => AutonomyLevel
  private readonly standingApprovalsFor?: (botId: string) => readonly StandingApprovalRef[]

  constructor(options: PolicyPermissionGateOptions) {
    this.policy = options.policy
    this.autonomyFor = options.autonomyFor
    this.standingApprovalsFor = options.standingApprovalsFor
  }

  async check(context: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    const standing = this.standingApprovalsFor?.(context.botId) ?? []
    const verdict = await this.policy.evaluate(call, {
      botId: context.botId,
      taskId: context.taskId,
      workspaceDir: context.workspaceDir,
      permissionLevel: context.level,
      autonomy: this.autonomyFor(context.botId),
      ...(standing.length === 0 ? {} : { standingApprovals: standing }),
    })
    if (verdict.decision === 'allow') return 'allow'
    if (verdict.decision === 'block') return 'deny'
    return 'ask'
  }

  async requestApproval(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
  ): Promise<ApprovalResult> {
    throw new FatalError(reason, {
      code: 'approval_required',
      details: { tool: call.name, taskId: context.taskId, botId: context.botId },
    })
  }
}
