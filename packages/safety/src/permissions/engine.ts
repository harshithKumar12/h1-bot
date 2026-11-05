import { randomUUID } from 'node:crypto'
import type {
  ApprovalId,
  ApprovalResult,
  PermissionContext,
  PermissionDecision,
  PermissionPort,
  ToolCall,
} from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import { Redactor } from '../redaction/redactor.js'
import type { PermissionEvaluation } from '../types.js'
import { hostPlatform, normalizeWorkspaceRoot } from '../workspace/paths.js'
import { ApprovalGate, type ApprovalRequestOptions } from './approval-gate.js'
import { REASON, explainReasons, isPermissionLevel } from './levels.js'
import { PermissionPolicy, type PermissionPolicyOptions } from './policy.js'
import { ToolRegistry } from './categories.js'

export interface PermissionGrant {
  readonly grantId: string
  readonly context: PermissionContext
  readonly call: ToolCall
  readonly evaluation: PermissionEvaluation
  readonly approvalId?: ApprovalId
  readonly expiresAt: number
}

export interface AuthorizeOptions {
  /** An approval already obtained through the UI. Single use. */
  readonly approvalId?: ApprovalId
  readonly timeoutMs?: number
  /** Override the human-facing reason (defaults to the policy explanation). */
  readonly reason?: string
}

export interface PermissionEngineOptions {
  readonly policy?: PermissionPolicy
  readonly registry?: ToolRegistry
  readonly gate?: ApprovalGate
  readonly redactor?: Redactor
  readonly now?: () => number
  readonly platform?: string
  /** How long a grant stays valid between authorize and execute. */
  readonly grantTtlMs?: number
  readonly approvalTimeoutMs?: number
}

function denyEvaluation(reason: string): PermissionEvaluation {
  return Object.freeze({
    decision: 'deny' as const,
    category: 'unknown' as const,
    risk: 'critical' as const,
    reasons: [reason],
    mandatoryApproval: true,
    profile: null,
  })
}

function assertId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new SafetyError('invalid_permission_context', `The permission context has no valid ${label}.`)
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new SafetyError('invalid_permission_context', `The ${label} contains control characters.`)
    }
  }
  return value
}

/**
 * The permission engine in front of every tool call (checklist P6).
 *
 * `check` is the cheap gate required by `PermissionPort`; `authorize` is the
 * flow real callers use: it evaluates, blocks for approval when needed,
 * consumes the approval so it cannot be replayed, and returns a single-use
 * grant that the executor must hand back to `consumeGrant` before running.
 */
export class PermissionEngine implements PermissionPort {
  readonly policy: PermissionPolicy
  readonly gate: ApprovalGate
  readonly redactor: Redactor
  private readonly now: () => number
  private readonly platform: string
  private readonly grantTtlMs: number
  private readonly approvalTimeoutMs: number
  private readonly usedGrants = new Set<string>()

  constructor(options: PermissionEngineOptions = {}) {
    this.platform = hostPlatform(options.platform)
    this.redactor = options.redactor ?? new Redactor()
    this.now = options.now ?? (() => Date.now())
    this.grantTtlMs = options.grantTtlMs ?? 60_000
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 30 * 60_000
    const policyOptions: PermissionPolicyOptions = {
      platform: this.platform,
      ...(options.registry ? { registry: options.registry } : {}),
    }
    this.policy = options.policy ?? new PermissionPolicy(policyOptions)
    this.gate =
      options.gate ??
      new ApprovalGate({
        redactor: this.redactor,
        platform: this.platform,
        now: this.now,
        defaultTimeoutMs: this.approvalTimeoutMs,
      })
  }

  normalizeContext(context: PermissionContext): PermissionContext {
    if (typeof context !== 'object' || context === null) {
      throw new SafetyError('invalid_permission_context', 'The permission context is missing.')
    }
    const botId = assertId(context.botId, 'bot id')
    const taskId = assertId(context.taskId, 'task id')
    if (!isPermissionLevel(context.level)) {
      throw new SafetyError('invalid_permission_context', 'The permission level is not recognised.')
    }
    if (typeof context.workspaceDir !== 'string' || context.workspaceDir.length === 0) {
      throw new SafetyError('invalid_permission_context', 'The permission context has no workspace folder.')
    }
    const workspaceDir = normalizeWorkspaceRoot(context.workspaceDir, { platform: this.platform })
    return Object.freeze({ botId, taskId, workspaceDir, level: context.level })
  }

  evaluate(context: PermissionContext, call: ToolCall): PermissionEvaluation {
    try {
      return this.policy.evaluate(this.normalizeContext(context), call)
    } catch (error) {
      const reason = error instanceof SafetyError ? error.safetyCode : REASON.invalidContext
      return denyEvaluation(reason)
    }
  }

  async check(context: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    return this.evaluate(context, call).decision
  }

  async requestApproval(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
  ): Promise<ApprovalResult> {
    return this.requestWithOptions(context, call, reason, {})
  }

  private async requestWithOptions(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
    options: ApprovalRequestOptions,
  ): Promise<ApprovalResult> {
    const normalized = this.normalizeContext(context)
    const evaluation = this.policy.evaluate(normalized, call)
    if (evaluation.decision === 'deny') {
      throw new SafetyError('permission_denied', 'This action is not allowed at this permission level.', {
        reasons: evaluation.reasons,
      })
    }
    return this.gate.request(normalized, call, reason, {
      mandatory: evaluation.mandatoryApproval,
      timeoutMs: options.timeoutMs ?? this.approvalTimeoutMs,
      ...(options.allowAlwaysApprove !== undefined
        ? { allowAlwaysApprove: options.allowAlwaysApprove }
        : {}),
    })
  }

  /**
   * Full authorization: evaluate, ask a human when required, consume the
   * approval, and return a grant. Denials and rejected/expired approvals throw.
   */
  async authorize(
    context: PermissionContext,
    call: ToolCall,
    options: AuthorizeOptions = {},
  ): Promise<PermissionGrant> {
    const normalized = this.normalizeContext(context)
    const evaluation = this.policy.evaluate(normalized, call)
    if (evaluation.decision === 'deny') {
      throw new SafetyError('permission_denied', explainReasons(evaluation.reasons), {
        reasons: evaluation.reasons,
        tool: call.name,
      })
    }

    const reason = options.reason ?? explainReasons(evaluation.reasons)
    let approvalId: ApprovalId | undefined
    if (evaluation.decision === 'ask') {
      if (options.approvalId !== undefined) {
        this.gate.consume(options.approvalId, normalized, call)
        approvalId = options.approvalId
      } else {
        const result = await this.gate.request(normalized, call, reason, {
          mandatory: evaluation.mandatoryApproval,
          timeoutMs: options.timeoutMs ?? this.approvalTimeoutMs,
        })
        if (result.outcome !== 'approved') {
          throw new SafetyError('approval_rejected', 'The action was not approved.', {
            requestId: result.requestId,
            reasons: evaluation.reasons,
          })
        }
        this.gate.consume(result.requestId, normalized, call)
        approvalId = result.requestId
      }
    }

    return Object.freeze({
      grantId: `grant_${randomUUID()}`,
      context: normalized,
      call,
      evaluation,
      ...(approvalId !== undefined ? { approvalId } : {}),
      expiresAt: this.now() + this.grantTtlMs,
    })
  }

  /**
   * Mark a grant used. Executors must call this immediately before running the
   * tool; a second call (or a stale grant) is refused.
   */
  consumeGrant(grant: PermissionGrant): void {
    if (this.usedGrants.has(grant.grantId)) {
      throw new SafetyError('approval_replayed', 'That permission grant was already used.')
    }
    if (this.now() >= grant.expiresAt) {
      throw new SafetyError('approval_expired', 'That permission grant expired before it was used.')
    }
    if (this.usedGrants.size >= 10_000) {
      const oldest = this.usedGrants.values().next()
      if (!oldest.done) this.usedGrants.delete(oldest.value)
    }
    this.usedGrants.add(grant.grantId)
  }
}
