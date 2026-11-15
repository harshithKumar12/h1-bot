import type { AutonomyLevel, RiskTier } from '@h1bot/contracts'
import type {
  NudgeActionKind,
  NudgeApprovalDecision,
  NudgeApprovalOutcome,
  NudgeApprovalRequest,
  NudgeApprovals,
  NudgeTierDecision,
  NudgeTierPolicyOptions,
} from './types.js'

/**
 * Every action a nudge can propose, classified with the same `RiskTier` names as
 * the runtime's policy engine (HX15). The classification is data: a model or a
 * rule cannot raise its own tier.
 *
 * - `start_task` (tier2) starts a bot task the user did not ask for yet.
 * - `draft_reply` (tier2) prepares an outbound message; it never sends through a
 *   read-only connector.
 * - `connector_write` (tier4) is blocked outright. The connectors in this
 *   package are read-only, so no approval can make a write legal.
 */
export const NUDGE_ACTION_TIERS: Readonly<Record<NudgeActionKind, RiskTier>> = Object.freeze({
  start_task: 'tier2',
  draft_reply: 'tier2',
  connector_write: 'tier4',
})

export function tierForAction(action: NudgeActionKind): RiskTier {
  return NUDGE_ACTION_TIERS[action]
}

const DEFAULT_AUTONOMY: AutonomyLevel = 'act_within_limits'

/**
 * The approval-tier decision for one proposed action, given the bot's autonomy
 * ladder rung. The loop refuses to execute anything this policy does not allow,
 * and asks a human whenever it says `requiresApproval`.
 */
export class NudgeTierPolicy {
  readonly autonomy: AutonomyLevel

  constructor(options: NudgeTierPolicyOptions = {}) {
    this.autonomy = options.autonomy ?? DEFAULT_AUTONOMY
  }

  decide(action: NudgeActionKind): NudgeTierDecision {
    const tier = tierForAction(action)
    if (tier === 'tier4') {
      return {
        action,
        tier,
        allowed: false,
        requiresApproval: false,
        reason: 'tier4 is a hard block; read-only connectors are never written through',
      }
    }
    if (this.autonomy === 'suggest_only') {
      return {
        action,
        tier,
        allowed: false,
        requiresApproval: false,
        reason: 'the bot is on suggest_only and may not act',
      }
    }
    if (this.autonomy === 'draft_and_wait') {
      return {
        action,
        tier,
        allowed: true,
        requiresApproval: true,
        reason: 'draft_and_wait asks before anything leaves the bot',
      }
    }
    if (this.autonomy === 'act_and_report') {
      return {
        action,
        tier,
        allowed: true,
        requiresApproval: tier === 'tier3',
        reason: 'act_and_report runs up to tier2 and reports after',
      }
    }
    return {
      action,
      tier,
      allowed: true,
      requiresApproval: tier === 'tier2' || tier === 'tier3',
      reason: 'act_within_limits asks from tier2 up',
    }
  }
}

/**
 * Fail closed when the host has wired no approval surface: an action that needs
 * a human is recorded as rejected and nothing runs.
 */
export class DenyAllNudgeApprovals implements NudgeApprovals {
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  async request(_input: NudgeApprovalRequest): Promise<NudgeApprovalDecision> {
    return {
      outcome: 'rejected',
      decidedBy: 'system:no-approver-configured',
      decidedAt: this.now(),
      reason: 'approvals_not_configured',
    }
  }
}

/** Test/demo approver with a fixed outcome. It still records every request. */
export class RecordingNudgeApprovals implements NudgeApprovals {
  readonly requests: NudgeApprovalRequest[] = []
  private readonly now: () => number
  private readonly outcome: NudgeApprovalOutcome
  private readonly decidedBy: string

  constructor(
    outcome: NudgeApprovalOutcome = 'approved',
    options: { now?: () => number; decidedBy?: string } = {},
  ) {
    this.outcome = outcome
    this.now = options.now ?? Date.now
    this.decidedBy = options.decidedBy ?? 'test:user'
  }

  async request(input: NudgeApprovalRequest): Promise<NudgeApprovalDecision> {
    this.requests.push(input)
    return { outcome: this.outcome, decidedBy: this.decidedBy, decidedAt: this.now() }
  }
}
