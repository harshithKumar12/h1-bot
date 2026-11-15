import { ConnectorError } from './errors.js'
import type { ConnectorItem, NudgeDraft, NudgeRule, RuleContext } from './types.js'
import { boundedBody, boundedTitle, requirePositiveInteger } from './util.js'

const STOPWORDS: ReadonlySet<string> = new Set([
  'about',
  'after',
  'again',
  'against',
  'align',
  'catch',
  'catchup',
  'check',
  'checkin',
  'daily',
  'discuss',
  'follow',
  'followup',
  'meeting',
  'monthly',
  'quick',
  'review',
  'standup',
  'sync',
  'team',
  'weekly',
  'with',
  'your',
])

function words(text: string, minimumLength: number): Set<string> {
  const found = new Set<string>()
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < minimumLength) continue
    if (STOPWORDS.has(raw)) continue
    found.add(raw)
  }
  return found
}

export interface MeetingPrepRuleOptions {
  /** How close the meeting must be for the rule to fire. Default 120 minutes. */
  readonly leadMinutes?: number
  /** How far back a related email counts as prep. Default 48 hours. */
  readonly lookbackMs?: number
  /** Extra subject words that count as prep material. */
  readonly prepKeywords?: readonly string[]
  readonly minimumTokenLength?: number
}

const DEFAULT_PREP_KEYWORDS = Object.freeze(['agenda', 'prep', 'brief', 'notes', 'deck'])

/**
 * "A meeting starts soon and there is no prep." Prep evidence is either a
 * related email in the lookback window (shared title word, or an email to/from
 * an attendee whose subject is agenda/brief/notes/…) or a calendar block titled
 * as prep before the meeting. Without evidence the rule emits a nudge with a
 * tier2 `start_task` proposal; it never creates the task itself.
 */
export class MeetingPrepRule implements NudgeRule {
  readonly id = 'meeting-without-prep'
  readonly sources = ['calendar'] as const
  private readonly leadMs: number
  private readonly lookbackMs: number
  private readonly prepKeywords: readonly string[]
  private readonly minimumTokenLength: number

  constructor(options: MeetingPrepRuleOptions = {}) {
    const leadMinutes = options.leadMinutes ?? 120
    const minimumTokenLength = options.minimumTokenLength ?? 4
    if (!Number.isInteger(leadMinutes) || leadMinutes <= 0 || leadMinutes > 24 * 60) {
      throw new ConnectorError('invalid_config', 'MeetingPrepRule.leadMinutes must be 1..1440')
    }
    if (
      options.lookbackMs !== undefined &&
      (!Number.isFinite(options.lookbackMs) || options.lookbackMs <= 0)
    ) {
      throw new ConnectorError('invalid_config', 'MeetingPrepRule.lookbackMs must be positive')
    }
    if (!Number.isInteger(minimumTokenLength) || minimumTokenLength < 3) {
      throw new ConnectorError('invalid_config', 'MeetingPrepRule.minimumTokenLength must be at least 3')
    }
    this.leadMs = leadMinutes * 60_000
    this.lookbackMs = options.lookbackMs ?? 48 * 60 * 60 * 1_000
    this.prepKeywords = Object.freeze(
      (options.prepKeywords ?? DEFAULT_PREP_KEYWORDS).map((word) => word.toLowerCase()),
    )
    this.minimumTokenLength = minimumTokenLength
  }

  evaluate(item: ConnectorItem, context: RuleContext): NudgeDraft | null {
    if (item.source !== 'calendar' || item.cancelled === true || item.allDay === true) return null
    if (item.free === true) return null
    const startsAt = item.startsAt
    if (startsAt === undefined) return null
    const untilStart = startsAt - context.now
    if (untilStart <= 0 || untilStart > this.leadMs) return null
    if (this.findPrep(item, context) !== undefined) return null

    const minutes = Math.max(1, Math.round(untilStart / 60_000))
    const title = boundedTitle(`Prep for "${item.title}"`)
    const body = boundedBody(
      `Starts in ${minutes} minute${minutes === 1 ? '' : 's'} and no agenda, brief or related email was found in the last ${Math.round(this.lookbackMs / 3_600_000)} hours.`,
    )
    if (title === undefined || body === undefined) return null
    return {
      ruleId: this.id,
      priority: 'high',
      title,
      body,
      sourceItemIds: [item.externalId],
      dedupeKey: `meeting-prep:${item.connectorId}:${item.externalId}`,
      action: {
        kind: 'start_task',
        label: 'Prepare for this meeting',
        goal: `Prepare for "${item.title}"`,
        instructions:
          'Find the related emails and documents, then write a short brief: goal, attendees, open questions and a suggested agenda.',
      },
    }
  }

  private findPrep(event: ConnectorItem, context: RuleContext): ConnectorItem | undefined {
    const eventWords = words(event.title, this.minimumTokenLength)
    const attendees = new Set(event.attendees ?? [])
    for (const item of context.items) {
      if (item.connectorId === event.connectorId && item.externalId === event.externalId) continue

      if (item.source === 'gmail') {
        if (context.now - item.receivedAt > this.lookbackMs) continue
        if (sharesWord(item.title, eventWords, this.minimumTokenLength)) return item
        const related =
          (item.from !== undefined && attendees.has(item.from)) ||
          (item.to ?? []).some((address) => attendees.has(address))
        if (!related) continue
        const lower = item.title.toLowerCase()
        if (this.prepKeywords.some((keyword) => lower.includes(keyword))) return item
        continue
      }

      if (item.source === 'calendar' && item.startsAt !== undefined && item.startsAt < (event.startsAt ?? 0)) {
        const lower = item.title.toLowerCase()
        const isPrep = this.prepKeywords.some((keyword) => lower.includes(keyword))
        if (isPrep && sharesWord(item.title, eventWords, this.minimumTokenLength)) return item
      }
    }
    return undefined
  }
}

function sharesWord(
  text: string,
  expected: ReadonlySet<string>,
  minimumLength: number,
): boolean {
  if (expected.size === 0) return false
  for (const word of words(text, minimumLength)) {
    if (expected.has(word)) return true
  }
  return false
}

export interface AwaitingReplyRuleOptions {
  /** How long a message must have gone unanswered. Default 24 hours. */
  readonly minAgeMs?: number
  /** Only messages the provider marked important. Default true. */
  readonly importantOnly?: boolean
}

/**
 * "An important message has waited X hours without a reply." It looks at the
 * whole thread window, so an outbound message after the inbound one is proof of
 * a reply. The proposal is `draft_reply` (tier2); sending stays a human action.
 */
export class AwaitingReplyRule implements NudgeRule {
  readonly id = 'email-awaiting-reply'
  readonly sources = ['gmail'] as const
  private readonly minAgeMs: number
  private readonly importantOnly: boolean

  constructor(options: AwaitingReplyRuleOptions = {}) {
    if (
      options.minAgeMs !== undefined &&
      (!Number.isFinite(options.minAgeMs) || options.minAgeMs <= 0)
    ) {
      throw new ConnectorError('invalid_config', 'AwaitingReplyRule.minAgeMs must be positive')
    }
    this.minAgeMs = options.minAgeMs ?? 24 * 60 * 60 * 1_000
    this.importantOnly = options.importantOnly ?? true
  }

  evaluate(item: ConnectorItem, context: RuleContext): NudgeDraft | null {
    if (item.source !== 'gmail' || item.direction !== 'inbound') return null
    if (this.importantOnly && item.important !== true) return null
    if (item.threadId === undefined) return null
    if (context.now - item.receivedAt < this.minAgeMs) return null

    const replied = context.items.some(
      (other) =>
        other.source === 'gmail' &&
        other.threadId === item.threadId &&
        other.direction === 'outbound' &&
        other.receivedAt > item.receivedAt,
    )
    if (replied) return null

    const hours = Math.round((context.now - item.receivedAt) / 3_600_000)
    const title = boundedTitle(`Reply to "${item.title}"`)
    const body = boundedBody(
      `${item.from ?? 'An important sender'} has been waiting ${hours} hour${hours === 1 ? '' : 's'}. Nothing was sent on this thread since it arrived.`,
    )
    if (title === undefined || body === undefined) return null
    return {
      ruleId: this.id,
      priority: 'normal',
      title,
      body,
      sourceItemIds: [item.externalId],
      dedupeKey: `awaiting-reply:${item.connectorId}:${item.threadId}`,
      action: {
        kind: 'draft_reply',
        label: 'Draft a reply',
        target: { connectorId: item.connectorId, threadId: item.threadId, externalId: item.externalId },
      },
    }
  }
}

/** Runs the registered rules over one item and bounds/validates their drafts. */
export class NudgeRuleEngine {
  private readonly rules: readonly NudgeRule[]

  constructor(rules: readonly NudgeRule[]) {
    const ids = new Set<string>()
    for (const rule of rules) {
      if (typeof rule.id !== 'string' || rule.id.trim() === '' || rule.id.length > 128) {
        throw new ConnectorError('invalid_config', 'A nudge rule needs a bounded non-empty id')
      }
      if (ids.has(rule.id)) {
        throw new ConnectorError('invalid_config', 'Duplicate nudge rule id', { ruleId: rule.id })
      }
      if (rule.sources.length === 0) {
        throw new ConnectorError('invalid_config', 'A nudge rule must name at least one source', {
          ruleId: rule.id,
        })
      }
      ids.add(rule.id)
    }
    this.rules = Object.freeze([...rules])
  }

  /** Every rule that applies to the item's source, in registration order. */
  evaluateItem(item: ConnectorItem, context: RuleContext): readonly NudgeDraft[] {
    const drafts: NudgeDraft[] = []
    const seen = new Set<string>()
    for (const rule of this.rules) {
      if (!rule.sources.includes(item.source)) continue
      let draft: NudgeDraft | null
      try {
        draft = rule.evaluate(item, context)
      } catch {
        // A rule sees untrusted data. One bad rule must not stop the loop or
        // the other rules; the run report still counts the item as fetched.
        continue
      }
      if (draft === null) continue
      const normalized = normalizeDraft(draft)
      if (normalized === null || seen.has(normalized.dedupeKey)) continue
      seen.add(normalized.dedupeKey)
      drafts.push(normalized)
    }
    return drafts
  }
}

function normalizeDraft(draft: NudgeDraft): NudgeDraft | null {
  if (typeof draft.dedupeKey !== 'string' || draft.dedupeKey.trim() === '' || draft.dedupeKey.length > 256) {
    return null
  }
  const title = boundedTitle(draft.title)
  const body = boundedBody(draft.body)
  if (title === undefined || body === undefined) return null
  const ids: string[] = []
  for (const id of draft.sourceItemIds) {
    if (typeof id !== 'string' || id === '') continue
    if (ids.includes(id)) continue
    ids.push(id.slice(0, 256))
    if (ids.length >= 50) break
  }
  if (ids.length === 0) return null
  return Object.freeze({
    ...draft,
    title,
    body,
    sourceItemIds: Object.freeze(ids),
  })
}
