import type {
  ApprovalRequestRecord,
  ApprovalStatus,
  AutonomyLevel,
  BudgetLimits,
  BudgetUsage,
  NotificationKind,
  PolicyDecisionRecord,
  RiskTier,
} from '@h1bot/contracts'
import type { HarnessAuditRecord } from '../data/harness'

/**
 * Local copy of `isRiskTier`. Importing the guard from the contracts barrel at
 * runtime pulls the whole barrel (and its `node:crypto` dependency) into the
 * browser bundle, so the renderer keeps its own five-value check.
 */
const RISK_TIERS: ReadonlySet<string> = new Set(['tier0', 'tier1', 'tier2', 'tier3', 'tier4'])

function isRiskTier(value: unknown): value is RiskTier {
  return typeof value === 'string' && RISK_TIERS.has(value)
}

/** Plain labels for the policy tiers (docs/design-desktop §10: no jargon). */
export const TIER_LABELS: Readonly<Record<RiskTier, string>> = {
  tier0: 'Reads and local edits',
  tier1: 'Acts and reports',
  tier2: 'Asks first',
  tier3: 'Asks always',
  tier4: 'Blocked',
}

export function tierNumber(tier: RiskTier): number {
  return Number(tier.slice(4))
}

export function statusLabel(status: ApprovalStatus): string {
  switch (status) {
    case 'pending':
      return 'Waiting for a human'
    case 'escalated':
      return 'Escalated, still waiting'
    case 'approved':
      return 'Approved'
    case 'rejected':
      return 'Rejected'
    case 'expired':
      return 'Expired without an answer'
  }
}

/** A request is still open only while it waits; escalated is not approved. */
export function isOpen(request: ApprovalRequestRecord): boolean {
  return request.status === 'pending' || request.status === 'escalated'
}

export function openRequests(
  requests: readonly ApprovalRequestRecord[],
): readonly ApprovalRequestRecord[] {
  return requests.filter((request) => isOpen(request))
}

export interface KeyArg {
  readonly key: string
  readonly value: string
}

/**
 * Keys that must never reach the screen even if a server redaction regresses.
 * The server already sends redacted args; this is defence in depth.
 */
const SECRET_KEY = /(secret|token|password|passwd|api[_-]?key|authorization|cookie|credential|private[_-]?key)/i

function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return null
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/**
 * The redacted key arguments the server sends, flattened to a safe short list.
 * Nested objects are described by their shape, never dumped.
 */
export function keyArgs(args: unknown, limit = 4): readonly KeyArg[] {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return []
  const rows: KeyArg[] = []
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (rows.length >= limit) break
    if (SECRET_KEY.test(key)) continue
    const text = scalarText(value)
    if (text !== null) {
      rows.push({ key, value: truncate(text, 120) })
      continue
    }
    if (Array.isArray(value)) {
      rows.push({ key, value: `${value.length} ${value.length === 1 ? 'entry' : 'entries'}` })
    }
  }
  return rows
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m'
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (ms < minute) return 'under a minute'
  if (ms < hour) return `${Math.floor(ms / minute)}m`
  if (ms < day) {
    const hours = Math.floor(ms / hour)
    const minutes = Math.floor((ms % hour) / minute)
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
  }
  const days = Math.floor(ms / day)
  return `${days}d`
}

export function deadlineText(request: ApprovalRequestRecord, now: number): string {
  if (!isOpen(request)) return statusLabel(request.status)
  const left = request.expiresAt - now
  return left <= 0 ? 'Past its deadline, waiting to be closed' : `Expires in ${formatDuration(left)}`
}

export interface AutonomyOption {
  readonly level: AutonomyLevel
  readonly label: string
  readonly consequence: string
}

/** The four-rung ladder, in plain words (HX15). */
export const AUTONOMY_OPTIONS: readonly AutonomyOption[] = [
  {
    level: 'suggest_only',
    label: 'Suggest only',
    consequence: 'Plans the work and never runs a tool.',
  },
  {
    level: 'draft_and_wait',
    label: 'Draft and wait',
    consequence: 'Prepares each action and asks before anything runs.',
  },
  {
    level: 'act_within_limits',
    label: 'Act within limits',
    consequence: 'Runs reads and local steps; asks from tier 2 up.',
  },
  {
    level: 'act_and_report',
    label: 'Act and report',
    consequence: 'Runs up to tier 2 and reports after; tier 3 still asks.',
  },
]

export function autonomyOption(level: AutonomyLevel): AutonomyOption {
  return AUTONOMY_OPTIONS.find((option) => option.level === level) ?? AUTONOMY_OPTIONS[2]!
}

export function autonomyLabel(level: AutonomyLevel): string {
  return autonomyOption(level).label
}

export function formatTokens(tokens: number): string {
  return tokens.toLocaleString(undefined, { maximumFractionDigits: 0 })
}

export function formatCost(costUsd: number): string {
  if (costUsd === 0) return '$0.00'
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`
  return `$${costUsd.toFixed(2)}`
}

export interface BudgetMeterRow {
  readonly key: 'tokens' | 'costUsd' | 'wallClockMs' | 'toolCalls'
  readonly label: string
  readonly used: number
  readonly limit: number | undefined
  readonly usedLabel: string
  readonly limitLabel: string
  /** 0 to 1, clamped; 0 when there is no limit to fill. */
  readonly ratio: number
  readonly exhausted: boolean
}

interface MeterSpec {
  readonly key: BudgetMeterRow['key']
  readonly label: string
  readonly limitKey: keyof BudgetLimits
  readonly format: (value: number) => string
}

const METERS: readonly MeterSpec[] = [
  { key: 'tokens', label: 'Tokens', limitKey: 'maxTokens', format: formatTokens },
  { key: 'costUsd', label: 'Cost', limitKey: 'maxCostUsd', format: formatCost },
  { key: 'wallClockMs', label: 'Wall clock', limitKey: 'maxWallClockMs', format: (value) => formatDuration(value) },
  { key: 'toolCalls', label: 'Tool calls', limitKey: 'maxToolCalls', format: (value) => String(value) },
]

/**
 * Reads usage and limits the way `DurableBudgetStore.check` does: a meter is
 * exhausted at `used >= limit`, which is exactly when the runtime fails the
 * next step closed.
 */
export function budgetRows(usage: BudgetUsage, limits: BudgetLimits): readonly BudgetMeterRow[] {
  return METERS.map((spec) => {
    const used = usage[spec.key] ?? 0
    const limit = limits[spec.limitKey]
    const exhausted = limit !== undefined && used >= limit
    return {
      key: spec.key,
      label: spec.label,
      used,
      limit,
      usedLabel: spec.format(used),
      limitLabel: limit === undefined ? 'No limit' : spec.format(limit),
      ratio: limit === undefined || limit <= 0 ? 0 : Math.min(1, used / limit),
      exhausted,
    }
  })
}

export function budgetExhausted(rows: readonly BudgetMeterRow[]): boolean {
  return rows.some((row) => row.exhausted)
}

export const NOTICE_LABELS: Readonly<Record<NotificationKind, string>> = {
  'approval.request': 'Approval requested',
  'approval.reminder': 'Reminder sent',
  'approval.escalation': 'Escalated to a second channel',
  'approval.resolved': 'Approval resolved',
  'budget.warning': 'Budget warning',
  'budget.exceeded': 'Budget exhausted',
  'run.paused': 'Run paused',
  'run.resumed': 'Run resumed',
  'run.done': 'Run finished',
  'run.failed': 'Run failed',
}

export interface AuditFact {
  readonly label: string
  readonly value: string
}

const AUDIT_FIELDS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'tool', label: 'Tool' },
  { key: 'tier', label: 'Tier' },
  { key: 'decision', label: 'Verdict' },
  { key: 'reason', label: 'Reason' },
  { key: 'approvalId', label: 'Approval' },
  { key: 'outcome', label: 'Outcome' },
  { key: 'actor', label: 'Actor' },
]

/** Safe scalar facts from an audit row; unknown keys are not rendered. */
export function auditFacts(record: HarnessAuditRecord): readonly AuditFact[] {
  const facts: AuditFact[] = []
  for (const field of AUDIT_FIELDS) {
    const text = scalarText(record[field.key])
    if (text !== null) facts.push({ label: field.label, value: truncate(text, 160) })
  }
  return facts
}

/** The verdict sentence for one policy decision, without inventing one. */
export function decisionSummary(record: PolicyDecisionRecord): string {
  if (record.decision === 'allow') {
    return record.autoApproved ? 'Allowed automatically' : 'Allowed'
  }
  if (record.decision === 'ask') {
    return record.outcome === undefined
      ? 'Asked a human'
      : `Asked a human, then ${record.outcome}`
  }
  return 'Blocked'
}

/**
 * Narrows a serialised policy decision. The handle route types the row as an
 * indexed record, so the UI validates the fields it renders instead of casting.
 */
export function toPolicyDecision(value: unknown): PolicyDecisionRecord | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const decision = record.decision
  const outcome = record.outcome
  if (
    typeof record.at !== 'number' ||
    typeof record.botId !== 'string' ||
    typeof record.taskId !== 'string' ||
    typeof record.tool !== 'string' ||
    typeof record.argsHash !== 'string' ||
    typeof record.reason !== 'string' ||
    typeof record.autoApproved !== 'boolean' ||
    !isRiskTier(record.tier) ||
    (decision !== 'allow' && decision !== 'ask' && decision !== 'block')
  ) {
    return null
  }
  if (outcome !== undefined && outcome !== 'approved' && outcome !== 'rejected' && outcome !== 'expired') {
    return null
  }
  return value as PolicyDecisionRecord
}
