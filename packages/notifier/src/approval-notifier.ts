import type {
  ApprovalRequestRecord,
  NotificationAction,
  NotificationKind,
  NotificationMessage,
} from '@h1bot/contracts'
import type { DecisionAction } from './decision-endpoint.js'
import { isRecord, singleLine } from './util.js'

/** The four moments an approval produces a notification (HX3/HX4). */
export type ApprovalNotificationKind = 'request' | 'reminder' | 'escalation' | 'resolved'

const KIND_MAP: Readonly<Record<ApprovalNotificationKind, NotificationKind>> = {
  request: 'approval.request',
  reminder: 'approval.reminder',
  escalation: 'approval.escalation',
  resolved: 'approval.resolved',
}

/**
 * Keys that may leave the process in a notification. Everything else in the
 * arguments stays in the execution layer: a notification is rendered, mailed
 * and pushed to a phone, so it must never carry a message body, a header, a
 * token or a free-form payload.
 */
const SAFE_ARG_KEYS = ['host', 'path', 'recipient', 'amount'] as const

const MAX_ARG_LENGTH = 200

/**
 * Redacted key arguments: four allow-listed top-level keys, or the host and
 * path of a `url` argument with its query and fragment dropped (a signed URL's
 * query is a credential).
 */
export function safeKeyArgs(args: unknown): Readonly<Record<string, string>> {
  if (!isRecord(args)) return {}
  const result: Record<string, string> = {}

  for (const key of SAFE_ARG_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') {
      result[key] = singleLine(value, MAX_ARG_LENGTH)
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = String(value)
    }
  }

  if (result.host === undefined && typeof args.url === 'string') {
    try {
      const url = new URL(args.url)
      result.host = singleLine(url.host, MAX_ARG_LENGTH)
      if (result.path === undefined && url.pathname !== '') {
        result.path = singleLine(url.pathname, MAX_ARG_LENGTH)
      }
    } catch {
      // Not a URL: expose nothing rather than the raw string.
    }
  }

  return result
}

export interface ApprovalNotificationContext {
  readonly kind: ApprovalNotificationKind
  /** Authenticated endpoint that records the human's decision. */
  readonly decisionUrl: (requestId: string, action: DecisionAction) => string
  readonly now?: () => number
}

function isoTimestamp(ms: number): string {
  return new Date(ms).toISOString()
}

function resolvedVerb(request: ApprovalRequestRecord): string {
  if (request.status === 'approved') return 'Approved'
  if (request.status === 'rejected') return 'Rejected'
  if (request.status === 'expired') return 'Expired'
  return 'Decided'
}

function titleFor(request: ApprovalRequestRecord, kind: ApprovalNotificationKind): string {
  const tool = singleLine(request.tool, 80)
  switch (kind) {
    case 'request':
      return `Approval needed: ${tool}`
    case 'reminder':
      return `Still waiting for approval: ${tool}`
    case 'escalation':
      return `Escalated — no answer yet: ${tool}`
    case 'resolved':
      return `${resolvedVerb(request)}: ${tool}`
  }
}

function facts(request: ApprovalRequestRecord): string[] {
  return [
    `Tool: ${singleLine(request.tool, 80)}`,
    `Proposed action: ${singleLine(request.proposedOutcome, 300)}`,
    `Why it asked: ${singleLine(request.reason, 300)}`,
    `Risk: ${request.tier} — ${singleLine(request.riskSummary, 300)}`,
    `Asked: ${isoTimestamp(request.createdAt)}`,
    `Expires: ${isoTimestamp(request.expiresAt)}`,
  ]
}

function bodyFor(request: ApprovalRequestRecord, kind: ApprovalNotificationKind): string {
  const lines: string[] = []
  switch (kind) {
    case 'request':
      lines.push('The bot paused and needs your approval before it continues.', '')
      lines.push(...facts(request))
      break
    case 'reminder':
      lines.push('No decision yet — the bot is still paused.', '')
      lines.push(...facts(request))
      break
    case 'escalation':
      lines.push('No answer in time. Escalating so the wait is not silent.', '')
      lines.push(...facts(request))
      break
    case 'resolved': {
      const who = request.decidedBy === undefined ? '' : ` by ${singleLine(request.decidedBy, 80)}`
      const at = request.decidedAt === undefined ? '' : ` at ${isoTimestamp(request.decidedAt)}`
      lines.push(`This request was ${resolvedVerb(request).toLowerCase()}${who}${at}.`)
      break
    }
  }
  if (request.bundleId !== undefined) {
    lines.push('', `Bundle: ${singleLine(request.bundleId, 120)}`)
  }
  return lines.join('\n')
}

function actionsFor(
  request: ApprovalRequestRecord,
  kind: ApprovalNotificationKind,
  decisionUrl: ApprovalNotificationContext['decisionUrl'],
): readonly NotificationAction[] {
  // A resolved request has nothing left to decide, and re-offering Approve on a
  // rejected request would be a lie.
  if (kind === 'resolved') return []
  return [
    { id: 'approve', label: 'Approve', url: decisionUrl(request.id, 'approve') },
    { id: 'reject', label: 'Reject', url: decisionUrl(request.id, 'reject') },
  ]
}

/**
 * Build the human-facing message for an approval. It carries the tool, the
 * redacted key arguments, the risk summary and two authenticated actions; it
 * never carries the full arguments, a message body or a secret.
 */
export function buildApprovalNotification(
  request: ApprovalRequestRecord,
  context: ApprovalNotificationContext,
): NotificationMessage {
  const keyArgs = safeKeyArgs(request.args)
  return {
    kind: KIND_MAP[context.kind],
    taskId: request.taskId,
    botId: request.botId,
    title: titleFor(request, context.kind),
    body: bodyFor(request, context.kind),
    tool: request.tool,
    ...(Object.keys(keyArgs).length === 0 ? {} : { keyArgs }),
    riskSummary: `${request.tier} — ${singleLine(request.riskSummary, 300)}`,
    requestId: request.id,
    actions: actionsFor(request, context.kind, context.decisionUrl),
    createdAt: (context.now ?? Date.now)(),
    // One delivery per request and stage, so a retry or a second tick cannot
    // notify the same human twice about the same moment.
    dedupeKey: `approval:${request.id}:${context.kind}`,
  }
}
