import type { AutonomyLevel, RiskTier } from '@h1bot/contracts'

/** How a connector receives work. A poll connector is asked; a push connector is told. */
export const CONNECTOR_MODES = ['poll', 'push'] as const
export type ConnectorMode = (typeof CONNECTOR_MODES)[number]

/**
 * The only outside systems this package reads. Both are read-only sources; the
 * write side of Gmail/Calendar is never part of the connector surface.
 */
export const CONNECTOR_SOURCES = ['gmail', 'calendar'] as const
export type ConnectorSource = (typeof CONNECTOR_SOURCES)[number]

export const NUDGE_PRIORITIES = ['low', 'normal', 'high'] as const
export type NudgePriority = (typeof NUDGE_PRIORITIES)[number]

/**
 * Local actions a nudge may propose. None of them writes through a connector:
 * `connector_write` exists so the read-only guard has a named refusal, and it is
 * tier4 (blocked) no matter what a human says.
 */
export const NUDGE_ACTION_KINDS = ['start_task', 'draft_reply', 'connector_write'] as const
export type NudgeActionKind = (typeof NUDGE_ACTION_KINDS)[number]

export const NUDGE_STATUSES = ['unread', 'read', 'dismissed', 'acted', 'rejected'] as const
export type NudgeStatus = (typeof NUDGE_STATUSES)[number]

export interface NudgeActionTarget {
  /** Connector the item came from, when the action points back at it. */
  readonly connectorId?: string
  readonly externalId?: string
  readonly threadId?: string
}

export interface NudgeAction {
  readonly kind: NudgeActionKind
  /** What the human sees on the button. */
  readonly label: string
  /** For `start_task`: the bot that would run the task. */
  readonly botId?: string
  readonly goal?: string
  readonly instructions?: string
  readonly target?: NudgeActionTarget
}

/**
 * One normalised, read-only item. It carries metadata only: no message body, no
 * attachments, no raw provider payload. `snippet` is bounded and control
 * characters are stripped by the mappers.
 */
export interface ConnectorItem {
  readonly connectorId: string
  readonly source: ConnectorSource
  readonly externalId: string
  readonly receivedAt: number
  readonly title: string
  // Gmail
  readonly threadId?: string
  readonly from?: string
  readonly to?: readonly string[]
  readonly labels?: readonly string[]
  readonly direction?: 'inbound' | 'outbound'
  readonly important?: boolean
  readonly snippet?: string
  // Calendar
  readonly startsAt?: number
  readonly endsAt?: number
  readonly attendees?: readonly string[]
  readonly cancelled?: boolean
  readonly allDay?: boolean
  /** Calendar "free" (transparent) blocks are not meetings that need prep. */
  readonly free?: boolean
}

export interface PollRequest {
  /** Opaque cursor returned by the previous poll, or null on the first poll. */
  readonly cursor: string | null
  readonly limit: number
  /** Start of the window the loop still cares about (epoch ms). */
  readonly since: number
  readonly now: number
}

export interface PollResult {
  readonly items: readonly ConnectorItem[]
  /** Opaque cursor for the next poll; null when the source has no more pages. */
  readonly cursor: string | null
}

interface ConnectorBase {
  readonly id: string
  readonly source: ConnectorSource
  /** Scopes the connector needs. Every one must be in the read-only allow-list. */
  readonly scopes: readonly string[]
  readonly mode: ConnectorMode
}

/** A connector the loop asks on a schedule (Gmail, Calendar over MCP). */
export interface PollConnector extends ConnectorBase {
  readonly mode: 'poll'
  poll(request: PollRequest): Promise<PollResult>
}

export interface PushDelivery {
  readonly payload: unknown
  readonly headers: Readonly<Record<string, string>>
  readonly now: number
}

/**
 * A connector a webhook/relay pushes into. `accept` authenticates the payload
 * itself (shared secret, HMAC); the loop applies scopes, rules, dedupe and
 * quiet hours after it returns, exactly as it does for a poll.
 */
export interface PushConnector extends ConnectorBase {
  readonly mode: 'push'
  accept(delivery: PushDelivery): Promise<PollResult>
}

export type Connector = PollConnector | PushConnector

export interface RuleContext {
  readonly now: number
  /** Bounded recent window across every connector, oldest first. */
  readonly items: readonly ConnectorItem[]
  readonly connectorId: string
}

export interface NudgeDraft {
  readonly ruleId: string
  readonly priority: NudgePriority
  readonly title: string
  readonly body: string
  readonly sourceItemIds: readonly string[]
  /**
   * Stable key for the same observation. Two polls that both see the same
   * meeting produce the same key, so dedupe emits one nudge.
   */
  readonly dedupeKey: string
  readonly action?: NudgeAction
}

export interface NudgeRule {
  readonly id: string
  readonly sources: readonly ConnectorSource[]
  evaluate(item: ConnectorItem, context: RuleContext): NudgeDraft | null
}

export interface Nudge {
  readonly id: string
  readonly ruleId: string
  readonly connectorId: string
  readonly priority: NudgePriority
  readonly title: string
  readonly body: string
  readonly createdAt: number
  readonly sourceItemIds: readonly string[]
  readonly dedupeKey: string
  readonly action?: NudgeAction
}

export interface NudgeRecord extends Nudge {
  readonly status: NudgeStatus
  readonly readAt?: number
  readonly dismissedAt?: number
  readonly decidedAt?: number
  readonly decidedBy?: string
  /** Set once the notifier accepted (or there is no notifier to call). */
  readonly notifiedAt?: number
}

/** What the host's notifier receives. Never contains an item body or a secret. */
export interface NudgeNotification {
  readonly id: string
  readonly ruleId: string
  readonly connectorId: string
  readonly priority: NudgePriority
  readonly title: string
  readonly body: string
}

export interface NudgeNotifier {
  deliver(notification: NudgeNotification): Promise<void>
}

export interface NudgeTierDecision {
  readonly action: NudgeActionKind
  readonly tier: RiskTier
  readonly allowed: boolean
  readonly requiresApproval: boolean
  readonly reason: string
}

export interface NudgeTierPolicyOptions {
  /** Defaults to `act_within_limits`, the runtime's default ladder rung. */
  readonly autonomy?: AutonomyLevel
}

export interface NudgeApprovalRequest {
  readonly nudgeId: string
  readonly connectorId: string
  readonly action: NudgeAction
  readonly tier: RiskTier
  readonly reason: string
  readonly requestedAt: number
  readonly expiresAt: number
}

export type NudgeApprovalOutcome = 'approved' | 'rejected' | 'expired'

export interface NudgeApprovalDecision {
  readonly outcome: NudgeApprovalOutcome
  readonly decidedBy: string
  readonly decidedAt: number
  readonly reason?: string
}

export interface NudgeApprovals {
  request(input: NudgeApprovalRequest): Promise<NudgeApprovalDecision>
}

export interface NudgeExecutionContext {
  readonly nudgeId: string
  readonly tier: RiskTier
  readonly decidedBy: string
  readonly executedAt: number
}

export interface NudgeExecutionResult {
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string
}

/** Performs an approved local action. Connectors are never written through it. */
export interface NudgeActionExecutor {
  execute(action: NudgeAction, context: NudgeExecutionContext): Promise<NudgeExecutionResult>
}

export interface ConnectorRunReport {
  readonly connectorId: string
  readonly mode: ConnectorMode
  readonly status: 'polled' | 'pushed' | 'skipped'
  readonly fetched: number
  readonly nudges: number
  readonly duplicates: number
  readonly delivered: number
  readonly held: number
  readonly skippedReason?: 'flag_disabled' | 'rate_limited' | 'connector_failed' | 'awaiting_push'
  readonly retryAfterMs?: number
  /** Stable error label; never a payload, URL or provider message. */
  readonly error?: string
}

export interface NudgeActResult {
  readonly nudgeId: string
  readonly executed: boolean
  readonly tier?: RiskTier
  readonly approvalStatus?: NudgeApprovalOutcome | 'not_required'
  readonly reason?: string
  readonly result?: unknown
}

/** A bounded list of delivery failures for the last run, for diagnostics. */
export interface NudgeDeliveryFailure {
  readonly nudgeId: string
  readonly error: string
}
