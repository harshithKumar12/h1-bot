import { describe, expect, test } from 'bun:test'
import {
  AwaitingReplyRule,
  ConnectorError,
  MeetingPrepRule,
  NudgeRuleEngine,
  type ConnectorItem,
  type NudgeDraft,
  type NudgeRule,
  type RuleContext,
} from '../src/index.js'
import { BASE_TIME, emailItem, eventItem } from './helpers.js'

function context(items: readonly ConnectorItem[], connectorId = 'calendar-main'): RuleContext {
  return { now: BASE_TIME, items, connectorId }
}

describe('meeting without prep', () => {
  const rule = new MeetingPrepRule()

  test('a meeting inside the lead window with no prep produces a tier2 proposal', () => {
    const event = eventItem()
    const draft = rule.evaluate(event, context([event]))
    expect(draft?.ruleId).toBe('meeting-without-prep')
    expect(draft?.priority).toBe('high')
    expect(draft?.title).toBe('Prep for "Q3 planning review"')
    expect(draft?.body).toContain('Starts in 45 minutes')
    expect(draft?.dedupeKey).toBe(`meeting-prep:calendar-main:${event.externalId}`)
    expect(draft?.action?.kind).toBe('start_task')
    expect(draft?.action?.goal).toContain('Q3 planning review')
  })

  test('a related email with a shared title word counts as prep', () => {
    const event = eventItem()
    const prep = emailItem({ title: 'Planning review agenda', from: 'someone@example.test' })
    expect(rule.evaluate(event, context([prep, event]))).toBeNull()
  })

  test('an agenda email from an attendee counts even without a shared title word', () => {
    const event = eventItem({ attendees: ['ada@example.test'] })
    const prep = emailItem({ title: 'Agenda for Monday', from: 'ada@example.test' })
    expect(rule.evaluate(event, context([prep, event]))).toBeNull()
  })

  test('an old email or one from a stranger does not count', () => {
    const event = eventItem({ attendees: ['ada@example.test'] })
    const stale = emailItem({ title: 'Agenda', from: 'ada@example.test', receivedAt: BASE_TIME - 49 * 3_600_000 })
    const stranger = emailItem({ title: 'Agenda', from: 'nobody@example.test' })
    expect(rule.evaluate(event, context([stale, stranger, event]))).not.toBeNull()
  })

  test('a calendar block titled as prep before the meeting counts', () => {
    const event = eventItem()
    const prep = eventItem({
      externalId: 'evt_prep',
      title: 'Planning prep',
      startsAt: BASE_TIME + 10 * 60_000,
      endsAt: BASE_TIME + 20 * 60_000,
    })
    expect(rule.evaluate(event, context([prep, event]))).toBeNull()
  })

  test('meetings outside the lead window, all-day, free, cancelled and past ones do not fire', () => {
    expect(rule.evaluate(eventItem({ startsAt: BASE_TIME + 121 * 60_000 }), context([]))).toBeNull()
    expect(rule.evaluate(eventItem({ allDay: true }), context([]))).toBeNull()
    expect(rule.evaluate(eventItem({ free: true }), context([]))).toBeNull()
    expect(rule.evaluate(eventItem({ cancelled: true }), context([]))).toBeNull()
    expect(rule.evaluate(eventItem({ startsAt: BASE_TIME - 1 }), context([]))).toBeNull()
  })

  test('a custom lead window is honoured and validated', () => {
    const shortLead = new MeetingPrepRule({ leadMinutes: 30 })
    expect(shortLead.evaluate(eventItem(), context([]))).toBeNull()
    expect(() => new MeetingPrepRule({ leadMinutes: 0 })).toThrow(ConnectorError)
    expect(() => new MeetingPrepRule({ leadMinutes: 1_441 })).toThrow(ConnectorError)
    expect(() => new MeetingPrepRule({ minimumTokenLength: 2 })).toThrow(ConnectorError)
  })
})

describe('email awaiting a reply', () => {
  const rule = new AwaitingReplyRule()

  test('an unanswered important message older than the threshold fires', () => {
    const mail = emailItem()
    const draft = rule.evaluate(mail, context([mail], 'gmail-main'))
    expect(draft?.ruleId).toBe('email-awaiting-reply')
    expect(draft?.priority).toBe('normal')
    expect(draft?.action?.kind).toBe('draft_reply')
    expect(draft?.action?.target?.threadId).toBe('thread_1')
    expect(draft?.dedupeKey).toBe('awaiting-reply:gmail-main:thread_1')
    expect(draft?.body).toContain('30 hours')
  })

  test('a later outbound message on the thread is proof of a reply', () => {
    const mail = emailItem()
    const sent = emailItem({
      externalId: 'msg_2',
      receivedAt: BASE_TIME - 2 * 3_600_000,
      direction: 'outbound',
      from: 'user@example.test',
    })
    expect(rule.evaluate(mail, context([mail, sent], 'gmail-main'))).toBeNull()
  })

  test('only important, unanswered, inbound mail is a candidate', () => {
    expect(rule.evaluate(emailItem({ important: false }), context([]))).toBeNull()
    expect(rule.evaluate(emailItem({ direction: 'outbound' }), context([]))).toBeNull()
    expect(rule.evaluate(emailItem({ receivedAt: BASE_TIME - 3_600_000 }), context([]))).toBeNull()
    expect(rule.evaluate(emailItem({ threadId: undefined }), context([]))).toBeNull()
    const anyImportance = new AwaitingReplyRule({ importantOnly: false })
    expect(anyImportance.evaluate(emailItem({ important: false }), context([]))).not.toBeNull()
  })
})

describe('rule engine', () => {
  const event = eventItem()

  test('duplicate rule ids are refused at construction', () => {
    const rule: NudgeRule = {
      id: 'same',
      sources: ['calendar'],
      evaluate: () => null,
    }
    expect(() => new NudgeRuleEngine([rule, { ...rule }])).toThrow(ConnectorError)
    expect(() => new NudgeRuleEngine([{ ...rule, id: '' }])).toThrow(ConnectorError)
    expect(() => new NudgeRuleEngine([{ ...rule, sources: [] }])).toThrow(ConnectorError)
  })

  test('a throwing rule does not stop the other rules', () => {
    const broken: NudgeRule = {
      id: 'broken',
      sources: ['calendar'],
      evaluate: () => {
        throw new Error('boom')
      },
    }
    const engine = new NudgeRuleEngine([broken, new MeetingPrepRule()])
    expect(engine.evaluateItem(event, context([event]))).toHaveLength(1)
  })

  test('a rule for another source is not run', () => {
    const engine = new NudgeRuleEngine([new MeetingPrepRule()])
    expect(engine.evaluateItem(emailItem(), context([emailItem()], 'gmail-main'))).toHaveLength(0)
  })

  test('drafts are bounded and duplicate keys collapse inside one item', () => {
    const draft: NudgeDraft = {
      ruleId: 'noisy',
      priority: 'low',
      title: `  ${'x'.repeat(400)}  `,
      body: 'body\u0000 with\u0007 control',
      sourceItemIds: ['a', 'a', ''],
      dedupeKey: 'one',
    }
    const noisy: NudgeRule = {
      id: 'noisy',
      sources: ['calendar'],
      evaluate: () => draft,
    }
    const engine = new NudgeRuleEngine([noisy])
    const drafts = engine.evaluateItem(event, context([event]))
    expect(drafts).toHaveLength(1)
    expect(drafts[0]?.title.length).toBeLessThanOrEqual(200)
    expect(drafts[0]?.title.endsWith('...')).toBe(true)
    expect(drafts[0]?.body).toBe('body with control')
    expect(drafts[0]?.sourceItemIds).toEqual(['a'])
  })

  test('a draft without a title, body or source id is dropped', () => {
    const blank: NudgeRule = {
      id: 'blank',
      sources: ['calendar'],
      evaluate: () => ({ ruleId: 'blank', priority: 'low', title: '  ', body: 'x', sourceItemIds: ['a'], dedupeKey: 'k' }),
    }
    expect(new NudgeRuleEngine([blank]).evaluateItem(event, context([event]))).toHaveLength(0)
    const noSource: NudgeRule = {
      id: 'no-source',
      sources: ['calendar'],
      evaluate: () => ({ ruleId: 'no-source', priority: 'low', title: 't', body: 'b', sourceItemIds: [], dedupeKey: 'k' }),
    }
    expect(new NudgeRuleEngine([noSource]).evaluateItem(event, context([event]))).toHaveLength(0)
  })
})
