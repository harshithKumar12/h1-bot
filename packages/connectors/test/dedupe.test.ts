import { describe, expect, test } from 'bun:test'
import {
  AwaitingReplyRule,
  ConnectorLoop,
  InMemoryDedupeStore,
  MeetingPrepRule,
  NudgeInbox,
  nudgeIdFor,
  stableKey,
} from '../src/index.js'
import { eventItem, emailItem, clock, FakePollConnector } from './helpers.js'

describe('InMemoryDedupeStore', () => {
  test('the first claim wins and the second is a duplicate', () => {
    const time = clock(1_000)
    const store = new InMemoryDedupeStore(time.now)
    expect(store.claim('k', time.now() + 1_000)).toBe(true)
    expect(store.claim('k', time.now() + 1_000)).toBe(false)
    expect(store.has('k')).toBe(true)
  })

  test('an expired claim can be taken again and prune removes it', () => {
    const time = clock(1_000)
    const store = new InMemoryDedupeStore(time.now)
    store.claim('k', 1_100)
    time.advance(99)
    expect(store.claim('k', 5_000)).toBe(false)
    time.advance(1)
    expect(store.has('k')).toBe(false)
    expect(store.claim('k', 5_000)).toBe(true)
    time.advance(10_000)
    expect(store.prune(time.now())).toBe(1)
  })

  test('stable keys and nudge ids do not change between calls', () => {
    expect(stableKey('same')).toBe(stableKey('same'))
    expect(stableKey('same')).toHaveLength(64)
    expect(nudgeIdFor('meeting-prep:calendar:1')).toBe(nudgeIdFor('meeting-prep:calendar:1'))
    expect(nudgeIdFor('a')).not.toBe(nudgeIdFor('b'))
  })
})

describe('the inbox is the second dedupe layer', () => {
  test('the same dedupe key never creates a second row', async () => {
    const inbox = new NudgeInbox({ now: () => 10_000 })
    const nudge = {
      id: nudgeIdFor('meeting-prep:calendar:1'),
      ruleId: 'meeting-without-prep',
      connectorId: 'calendar-main',
      priority: 'high' as const,
      title: 'Prep for "Q3 planning"',
      body: 'Starts soon.',
      createdAt: 10_000,
      sourceItemIds: ['evt_1'],
      dedupeKey: 'meeting-prep:calendar:1',
    }
    const first = await inbox.put(nudge)
    expect(first.duplicate).toBe(false)
    const second = await inbox.put({ ...nudge, title: 'Changed title' })
    expect(second.duplicate).toBe(true)
    expect(second.record.title).toBe('Prep for "Q3 planning"')
    expect(await inbox.list()).toHaveLength(1)
  })

  test('two polls that see the same meeting emit one nudge', async () => {
    const time = clock()
    const schedule = [{ items: [eventItem()], cursor: null }]
    const connector = new FakePollConnector('calendar-main', 'calendar', schedule)
    const loop = new ConnectorLoop({
      connectors: [connector],
      rules: [new MeetingPrepRule()],
      now: time.now,
      flags: { connectors: true },
      rateLimits: { sources: { calendar: { calls: 30, windowMs: 60_000, minIntervalMs: 0 } } },
    })

    const first = await loop.runOnce()
    expect(first[0]?.nudges).toBe(1)
    expect(first[0]?.duplicates).toBe(0)
    const second = await loop.runOnce()
    expect(second[0]?.nudges).toBe(0)
    expect(second[0]?.duplicates).toBe(1)
    expect(await loop.inbox.list()).toHaveLength(1)
  })

  test('an email seen twice in one batch is one item, not two nudges', async () => {
    const time = clock()
    const item = emailItem({ externalId: 'msg_same', threadId: 'thread_same' })
    const connector = new FakePollConnector('gmail-main', 'gmail', [
      { items: [item, item], cursor: null },
    ])
    const loop = new ConnectorLoop({
      connectors: [connector],
      rules: [new AwaitingReplyRule()],
      now: time.now,
      flags: { connectors: true },
    })
    const report = await loop.runOnce()
    expect(report[0]?.fetched).toBe(1)
    expect(report[0]?.nudges).toBe(1)
  })
})
