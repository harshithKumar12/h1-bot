import type { PermissionContext, PermissionPort, ToolCall } from '@h1bot/contracts'
import { safeMessage } from './redact.js'

export type PermissionDenialCode = 'permission_denied' | 'approval_rejected' | 'permission_error'

export type PermissionGateResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false
      readonly code: PermissionDenialCode
      readonly error: string
      readonly approvalId?: string
    }

/**
 * H5: the single gate in front of every tool call. `check` is consulted first;
 * `ask` blocks on the human approval port (P4). Any failure inside the
 * permission engine fails closed. Messages never contain tool input, because
 * input can carry secrets.
 */
export class PermissionGate {
  constructor(
    private readonly port: PermissionPort,
    private readonly context: PermissionContext,
    private readonly redactText: (text: string) => string = (text) => text,
  ) {}

  get permissionContext(): PermissionContext {
    return this.context
  }

  async authorize(call: ToolCall): Promise<PermissionGateResult> {
    let decision: Awaited<ReturnType<PermissionPort['check']>>
    try {
      decision = await this.port.check(this.context, call)
    } catch (error) {
      return {
        allowed: false,
        code: 'permission_error',
        error: `Permission check failed for ${call.name}; call denied (${safeMessage(error)})`,
      }
    }

    if (decision === 'allow') return { allowed: true }
    if (decision === 'deny') {
      return { allowed: false, code: 'permission_denied', error: `Tool call ${call.name} denied by policy` }
    }

    try {
      const result = await this.port.requestApproval(this.context, call, `Tool call ${call.name} requires approval`)
      if (result.outcome === 'approved') return { allowed: true }
      return {
        allowed: false,
        code: 'approval_rejected',
        error: `Tool call ${call.name} was rejected by the approver`,
        approvalId: result.requestId,
      }
    } catch (error) {
      return {
        allowed: false,
        code: 'permission_error',
        error: `Approval failed for ${call.name}; call denied (${this.redactText(safeMessage(error))})`,
      }
    }
  }
}
