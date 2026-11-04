import type {
  ApprovalResult,
  PermissionContext,
  PermissionDecision,
  PermissionPort,
  ToolCall,
} from '../ports/permission.js'

export type PermissionPolicy = (context: PermissionContext, call: ToolCall) => PermissionDecision
export type AutoDecide = (context: PermissionContext, call: ToolCall) => 'approved' | 'rejected'

/**
 * Default mock policy: shell access always asks; everything else is allowed.
 * Override with your own policy to model stricter rules.
 */
export const defaultPermissionPolicy: PermissionPolicy = (_context, call) => {
  if (call.name === 'shell' || call.name === 'computer') return 'ask'
  if (call.name === 'browser') return 'ask'
  return 'allow'
}

/** In-memory PermissionPort double. */
export class InMemoryPermission implements PermissionPort {
  private policy: PermissionPolicy
  private autoDecide: AutoDecide
  private counter = 0

  constructor(options: { policy?: PermissionPolicy; autoDecide?: AutoDecide } = {}) {
    this.policy = options.policy ?? defaultPermissionPolicy
    this.autoDecide = options.autoDecide ?? (() => 'approved')
  }

  setPolicy(policy: PermissionPolicy): void {
    this.policy = policy
  }

  setAutoDecide(autoDecide: AutoDecide): void {
    this.autoDecide = autoDecide
  }

  async check(context: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    return this.policy(context, call)
  }

  async requestApproval(
    context: PermissionContext,
    call: ToolCall,
    _reason: string,
  ): Promise<ApprovalResult> {
    this.counter += 1
    return {
      requestId: `approval_${this.counter}`,
      outcome: this.autoDecide(context, call),
      decidedAt: Date.now(),
    }
  }
}
