import type { BotId, TaskId } from '../types/ids.js'
import type { PermissionLevel, ToolCall } from './permission.js'

/**
 * Risk tiers (HX15). One editable data file decides which tier a call belongs
 * to; the model never gets a vote.
 *
 * - tier0 auto-allow: reads, search, list, git status/diff/log, edits inside
 *   the workspace (with a checkpoint), tests/builds, package installs from the
 *   default registries with install scripts disabled.
 * - tier1 act and report: local commits, HTTP GET to allow-listed hosts,
 *   drafting messages.
 * - tier2 ask: customer messages not covered by a standing approval, install
 *   scripts, unknown registries, git/URL dependencies, unknown commands.
 * - tier3 ask always: payments, deleting data outside a checkpoint,
 *   credentials, network writes to unknown hosts, anything outside the
 *   workspace. No setting can auto-allow these.
 * - tier4 hard block: exfiltrating secrets, editing the policy, system paths.
 */
export const RISK_TIERS = ['tier0', 'tier1', 'tier2', 'tier3', 'tier4'] as const
export type RiskTier = (typeof RISK_TIERS)[number]

/**
 * Per-bot autonomy ladder (HX15). Default is `act_within_limits`.
 * - suggest_only: plan only, never execute.
 * - draft_and_wait: prepare the action, always ask before it leaves the bot.
 * - act_within_limits: run tier0/tier1, ask from tier2 up.
 * - act_and_report: run tier0–tier2, report after; tier3 still asks.
 */
export const AUTONOMY_LEVELS = [
  'suggest_only',
  'draft_and_wait',
  'act_within_limits',
  'act_and_report',
] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export function isAutonomyLevel(value: unknown): value is AutonomyLevel {
  return typeof value === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(value)
}

export function isRiskTier(value: unknown): value is RiskTier {
  return typeof value === 'string' && (RISK_TIERS as readonly string[]).includes(value)
}

/** A standing approval that already covers an exact action (HX15). */
export interface StandingApprovalRef {
  readonly id: string
  readonly tool: string
  readonly argsHash: string
  readonly tier: RiskTier
  readonly expiresAt: number
  readonly uses: number
  readonly maxUses: number
}

export interface PolicyContext {
  readonly botId: BotId
  readonly taskId: TaskId
  /** Absolute, normalised workspace root. */
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
  readonly autonomy: AutonomyLevel
  /** Hosts a GET may reach without asking (tier1). */
  readonly allowedHosts?: readonly string[]
  /** Standing approvals already granted to this bot. */
  readonly standingApprovals?: readonly StandingApprovalRef[]
  /** Extra read-only root for the harness itself (never written). */
  readonly readOnlyDirs?: readonly string[]
}

/** What the human is asked to approve. Never contains raw secrets. */
export interface AskRequest {
  readonly tier: RiskTier
  readonly tool: string
  readonly argsHash: string
  readonly riskSummary: string
  /** What the bot will do if the human says yes. */
  readonly proposedOutcome: string
  readonly reason: string
  /** True for tier3/4: a standing approval can never cover it. */
  readonly mandatory: boolean
  readonly category: string
}

export type PolicyVerdict =
  | {
      readonly decision: 'allow'
      readonly tier: RiskTier
      readonly reason: string
      /** True when a standing approval or tier0 rule allowed it. */
      readonly autoApproved: boolean
    }
  | { readonly decision: 'ask'; readonly tier: RiskTier; readonly request: AskRequest }
  | { readonly decision: 'block'; readonly tier: RiskTier; readonly reason: string; readonly code: string }

/** Append-only policy audit record (HX10). */
export interface PolicyDecisionRecord {
  readonly at: number
  readonly botId: BotId
  readonly taskId: TaskId
  readonly tool: string
  readonly argsHash: string
  readonly tier: RiskTier
  readonly decision: 'allow' | 'ask' | 'block'
  readonly reason: string
  readonly autoApproved: boolean
  /** Set when a human later decided an Ask. */
  readonly approvalId?: string
  readonly outcome?: 'approved' | 'rejected' | 'expired'
}

/** One planned step for the pre-flight dry run. */
export interface PolicyPlanStep {
  readonly id?: string
  readonly title: string
  /** Tool names the plan is expected to use. */
  readonly tools?: readonly string[]
  /** Concrete calls, when the plan already knows them. */
  readonly calls?: readonly ToolCall[]
}

/**
 * The policy gate (HX2/HX10/HX15). It sits outside the model and in front of
 * every tool call. `evaluate` never blocks: an Ask is data, not a Promise.
 */
export interface PolicyPort {
  evaluate(toolCall: ToolCall, ctx: PolicyContext): Promise<PolicyVerdict>
  /**
   * Pre-flight approval bundle (HX4): evaluate the task's todo plan before any
   * step runs, collect every Ask, and return them so the runner can request
   * one bundle at task start.
   */
  dryRun(plan: readonly PolicyPlanStep[], ctx: PolicyContext): Promise<readonly AskRequest[]>
  /** Every decision, in order. Required for the "why was this auto-approved" view. */
  decisions(): readonly PolicyDecisionRecord[]
}


