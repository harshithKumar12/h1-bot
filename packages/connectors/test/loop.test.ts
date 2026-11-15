import { describe, expect, test } from 'bun:test'
import {
  AwaitingReplyRule,
  ConnectorError,
  ConnectorLoop,
  MeetingPrepRule,
  RecordingNudgeNotifier,
  type ConnectorLoopOptions,
  type NudgeNotification,
  type NudgeNotifier,
  type PollResult,
} from '../src/index.js'
import {
  BASE_TIME,
  FakePollConnector,
  FakePushConnector,
  ThrowingConnector,
  clock,
  emailItem,
  eventItem,
} from './helpers.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const FLAG_ON = { connectors: true }

function calendarLoop(overrides: Partial<ConnectorLoopOptions> = {}): {
  loop: ConnectorLoop
  calendar: FakePollConnector
  notifier: RecordingNudgeNotifier
  events: ReturnType<typeof clock>
} {
  const events = clock()
  const calendar = new FakePollConnector('calendar-main', 'calendar', [
    { items: [eventItem()], cursor: null },
  ])
  const notifier = new RecordingNudgeNotifier()
  const loop = new ConnectorLoop({
    connectors: [calendar],
    rules: [new MeetingPrepRule()],
    notifier,
    now: events.now,
    flags: FLAG_ON,
    ...overrides,
  })
  return { loop, calendar, notifier, events }
}

describe('the connector loop', () => {
  test('fetches nothing while the connectors flag is off', async () => {
    const events = clock()
    const gmail = new FakePollConnector('gmail-main', 'gmail', [
      { items: [emailItem()], cursor: null },
    ])
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      { items: [eventItem()], cursor: null },
    ])
    const notifier = new RecordingNudgeNotifier()
    const loop = new ConnectorLoop({
      connectors: [gmail, calendar],
      rules: [new MeetingPrepRule(), new AwaitingReplyRule()],
      notifier,
      now: events.now,
    })

    expect(loop.enabled()).toBe(false)
    const reports = await loop.runOnce()
    expect(reports.map((report) => report.skippedReason)).toEqual(['flag_disabled', 'flag_disabled'])
    expect(gmail.requests).toHaveLength(0)
    expect(calendar.requests).toHaveLength(0)
    expect(await loop.inbox.list()).toHaveLength(0)
    expect(notifier.delivered).toHaveLength(0)
    expect(await loop.flushHeld()).toBe(0)
  })

  test('one tick turns a soon meeting and an unanswered email into two inbox nudges', async () => {
    const events = clock()
    const mail = emailItem({ title: 'Invoice question', threadId: 'thread_9', externalId: 'msg_9' })
    const gmail = new FakePollConnector('gmail-main', 'gmail', [{ items: [mail], cursor: null }])
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      { items: [eventItem()], cursor: null },
    ])
    const notifier = new RecordingNudgeNotifier()
    const loop = new ConnectorLoop({
      connectors: [gmail, calendar],
      rules: [new MeetingPrepRule(), new AwaitingReplyRule()],
      notifier,
      now: events.now,
      flags: FLAG_ON,
    })

    const reports = await loop.runOnce()
    expect(reports).toMatchObject([
      { connectorId: 'gmail-main', status: 'polled', fetched: 1, nudges: 1, duplicates: 0, delivered: 1, held: 0 },
      { connectorId: 'calendar-main', status: 'polled', fetched: 1, nudges: 1, duplicates: 0, delivered: 1, held: 0 },
    ])

    const inbox = await loop.inbox.list()
    expect(inbox.map((record) => record.ruleId).toSorted()).toEqual([
      'email-awaiting-reply',
      'meeting-without-prep',
    ])
    expect(inbox.every((record) => record.status === 'unread')).toBe(true)
    expect(inbox.every((record) => record.notifiedAt === BASE_TIME)).toBe(true)
    expect(notifier.delivered.map((notification) => notification.ruleId).toSorted()).toEqual([
      'email-awaiting-reply',
      'meeting-without-prep',
    ])
    // The loop hands over metadata only: never the message snippet.
    expect(JSON.stringify(inbox)).not.toContain('numbers before Monday')
    expect(JSON.stringify(notifier.delivered)).not.toContain('numbers before Monday')
  })

  test('a second poll over the same items is deduped instead of repeating the nudge', async () => {
    const { loop, notifier, events } = calendarLoop()

    expect((await loop.runOnce())[0]).toMatchObject({ nudges: 1, duplicates: 0, delivered: 1 })
    events.advance(6_000)
    expect((await loop.runOnce())[0]).toMatchObject({ nudges: 0, duplicates: 1, delivered: 0 })

    expect(await loop.inbox.list()).toHaveLength(1)
    expect(notifier.delivered).toHaveLength(1)
  })

  test('a poll inside the minimum interval is skipped as rate limited', async () => {
    const events = clock()
    const gmail = new FakePollConnector('gmail-main', 'gmail', [{ items: [], cursor: null }])
    const loop = new ConnectorLoop({ connectors: [gmail], now: events.now, flags: FLAG_ON })

    expect((await loop.runOnce())[0]?.status).toBe('polled')
    const skipped = (await loop.runOnce())[0]
    expect(skipped).toMatchObject({ status: 'skipped', skippedReason: 'rate_limited' })
    expect(skipped?.retryAfterMs).toBe(5_000)
    expect(gmail.requests).toHaveLength(1)

    events.advance(5_000)
    expect((await loop.runOnce())[0]?.status).toBe('polled')
    expect(gmail.requests).toHaveLength(2)
  })

  test('one failing connector does not stop the loop and its error stays a label', async () => {
    const events = clock()
    const broken = new ThrowingConnector('gmail-main', 'gmail')
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      { items: [eventItem()], cursor: null },
    ])
    const loop = new ConnectorLoop({
      connectors: [broken, calendar],
      rules: [new MeetingPrepRule()],
      now: events.now,
      flags: FLAG_ON,
    })

    const reports = await loop.runOnce()
    expect(reports[0]).toMatchObject({
      connectorId: 'gmail-main',
      status: 'skipped',
      skippedReason: 'connector_failed',
      error: 'Error',
    })
    expect(reports[1]).toMatchObject({
      connectorId: 'calendar-main',
      status: 'polled',
      fetched: 1,
      delivered: 1,
    })
    expect(JSON.stringify(reports)).not.toContain('secret.example.test')
    expect(JSON.stringify(reports)).not.toContain('token=abc')
    expect(broken.calls).toBe(1)
    expect(await loop.inbox.unreadCount()).toBe(1)
  })

  test('quiet hours record the nudge silently, then flushHeld delivers it after the window', async () => {
    const { loop, notifier, events } = calendarLoop({
      quietHours: { enabled: true, start: '09:00', end: '10:00', timeZone: 'UTC' },
    })

    expect((await loop.runOnce())[0]).toMatchObject({ nudges: 1, delivered: 0, held: 1 })
    expect(notifier.delivered).toHaveLength(0)
    const [held] = await loop.inbox.list()
    expect(held?.status).toBe('unread')
    expect(held?.notifiedAt).toBeUndefined()

    expect(await loop.flushHeld()).toBe(0)
    expect(notifier.delivered).toHaveLength(0)

    events.advance(HOUR)
    expect(await loop.flushHeld()).toBe(1)
    expect(notifier.delivered).toHaveLength(1)
    expect((await loop.inbox.list())[0]?.notifiedAt).toBe(BASE_TIME + HOUR)
    expect(await loop.flushHeld()).toBe(0)
  })

  test('an urgent nudge breaks a quiet window only when the user allowed it', async () => {
    const { loop, notifier } = calendarLoop({
      quietHours: {
        enabled: true,
        start: '09:00',
        end: '10:00',
        timeZone: 'UTC',
        allowUrgent: true,
      },
    })

    expect((await loop.runOnce())[0]).toMatchObject({ nudges: 1, delivered: 1, held: 0 })
    expect(notifier.delivered).toHaveLength(1)
    expect((await loop.inbox.list())[0]?.notifiedAt).toBe(BASE_TIME)
  })

  test('a notifier failure is reported and the notification stays held for a retry', async () => {
    const events = clock()
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      { items: [eventItem()], cursor: null },
    ])
    let failures = 1
    const attempts: NudgeNotification[] = []
    const flaky: NudgeNotifier = {
      async deliver(notification: NudgeNotification): Promise<void> {
        attempts.push(notification)
        if (failures > 0) {
          failures -= 1
          throw new Error('relay down')
        }
      },
    }
    const loop = new ConnectorLoop({
      connectors: [calendar],
      rules: [new MeetingPrepRule()],
      notifier: flaky,
      now: events.now,
      flags: FLAG_ON,
    })

    expect((await loop.runOnce())[0]).toMatchObject({ nudges: 1, delivered: 0, held: 1 })
    expect(loop.deliveryFailures()).toMatchObject([{ error: 'notifier_failed' }])
    expect((await loop.inbox.list())[0]?.notifiedAt).toBeUndefined()

    expect(await loop.flushHeld()).toBe(1)
    expect(attempts).toHaveLength(2)
    expect(loop.deliveryFailures()).toHaveLength(0)
    expect((await loop.inbox.list())[0]?.notifiedAt).toBe(BASE_TIME)
  })

  test('a push connector authenticates the payload before the same pipeline runs', async () => {
    const events = clock()
    const push = new FakePushConnector('gmail-push', 'gmail', 'relay-secret', () => [
      emailItem({ connectorId: 'gmail-push', externalId: 'msg_push', threadId: 'thread_push' }),
    ])
    const notifier = new RecordingNudgeNotifier()
    const loop = new ConnectorLoop({
      connectors: [push],
      rules: [new AwaitingReplyRule()],
      notifier,
      now: events.now,
      flags: FLAG_ON,
    })

    const rejected = await loop.deliverPush('gmail-push', { ok: true }, { 'x-relay-secret': 'wrong' })
    expect(rejected).toMatchObject({
      status: 'skipped',
      skippedReason: 'connector_failed',
      fetched: 0,
    })
    expect(await loop.inbox.list()).toHaveLength(0)

    events.advance(5_000)
    const accepted = await loop.deliverPush(
      'gmail-push',
      { ok: true },
      { 'x-relay-secret': 'relay-secret' },
    )
    expect(accepted).toMatchObject({ status: 'pushed', fetched: 1, nudges: 1, delivered: 1 })
    expect(notifier.delivered).toHaveLength(1)
  })

  test('deliverPush respects the flag and refuses unknown or poll-only connectors', async () => {
    const events = clock()
    const push = new FakePushConnector('gmail-push', 'gmail', 'relay-secret', () => [
      emailItem({ connectorId: 'gmail-push' }),
    ])
    const poll = new FakePollConnector('gmail-main', 'gmail', [{ items: [], cursor: null }])
    const off = new ConnectorLoop({ connectors: [push, poll], now: events.now })
    expect(
      await off.deliverPush('gmail-push', {}, { 'x-relay-secret': 'relay-secret' }),
    ).toMatchObject({ skippedReason: 'flag_disabled' })
    expect(push.deliveries).toHaveLength(0)

    const on = new ConnectorLoop({ connectors: [push, poll], now: events.now, flags: FLAG_ON })
    await expect(on.deliverPush('no-such-connector', {})).rejects.toThrow(ConnectorError)
    await expect(on.deliverPush('gmail-main', {})).rejects.toThrow('not a push connector')
    expect(await on.runOnce()).toMatchObject([
      { connectorId: 'gmail-push', skippedReason: 'awaiting_push' },
      { connectorId: 'gmail-main', status: 'polled' },
    ])
  })

  test('the loop passes the previous cursor and its bounds to the connector', async () => {
    const events = clock()
    const batches: PollResult[] = [
      { items: [], cursor: 'page-2' },
      { items: [], cursor: null },
      { items: [], cursor: 'page-3' },
    ]
    const gmail = new FakePollConnector('gmail-main', 'gmail', batches)
    const loop = new ConnectorLoop({
      connectors: [gmail],
      now: events.now,
      flags: FLAG_ON,
      maxItemsPerPoll: 7,
      window: { maxAgeMs: 2 * HOUR },
    })

    await loop.runOnce()
    expect(gmail.requests[0]).toMatchObject({
      cursor: null,
      limit: 7,
      since: BASE_TIME - 2 * HOUR,
      now: BASE_TIME,
    })
    events.advance(6_000)
    await loop.runOnce()
    expect(gmail.requests[1]?.cursor).toBe('page-2')
    events.advance(6_000)
    await loop.runOnce()
    expect(gmail.requests[2]?.cursor).toBeNull()
  })

  test('a connector cannot return another source and its own id is authoritative', async () => {
    const events = clock()
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      {
        items: [
          emailItem(),
          eventItem({ connectorId: 'other-calendar', externalId: 'evt_ok' }),
          eventItem({ externalId: '   ' }),
          eventItem({ externalId: 'evt_future', receivedAt: BASE_TIME + 2 * HOUR }),
        ],
        cursor: null,
      },
    ])
    const loop = new ConnectorLoop({
      connectors: [calendar],
      now: events.now,
      flags: FLAG_ON,
      window: { maxAgeMs: 24 * HOUR },
    })

    expect((await loop.runOnce())[0]).toMatchObject({ fetched: 1, nudges: 0 })
    const items = loop.recentItems()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      source: 'calendar',
      connectorId: 'calendar-main',
      externalId: 'evt_ok',
    })
  })

  test('the recent window is bounded by age and size', async () => {
    const events = clock()
    const calendar = new FakePollConnector('calendar-main', 'calendar', [
      {
        items: [
          eventItem({ externalId: 'stale', receivedAt: BASE_TIME - 3 * HOUR }),
          eventItem({ externalId: 'a', receivedAt: BASE_TIME - 10 * MINUTE }),
          eventItem({ externalId: 'b', receivedAt: BASE_TIME - 5 * MINUTE }),
          eventItem({ externalId: 'c', receivedAt: BASE_TIME - MINUTE }),
        ],
        cursor: null,
      },
    ])
    const loop = new ConnectorLoop({
      connectors: [calendar],
      now: events.now,
      flags: FLAG_ON,
      window: { maxItems: 2, maxAgeMs: 2 * HOUR },
    })

    await loop.runOnce()
    expect(loop.recentItems().map((item) => item.externalId)).toEqual(['b', 'c'])
  })

  test('registration refuses a write scope, a duplicate id and bad bounds', () => {
    const writeScope = new FakePollConnector('gmail-main', 'gmail', [], {
      scopes: ['https://www.googleapis.com/auth/gmail.modify'],
    })
    expect(() => new ConnectorLoop({ connectors: [writeScope] })).toThrow(ConnectorError)

    const first = new FakePollConnector('gmail-main', 'gmail', [])
    const second = new FakePollConnector('gmail-main', 'gmail', [])
    expect(() => new ConnectorLoop({ connectors: [first, second] })).toThrow(ConnectorError)

    expect(() => new ConnectorLoop({ maxItemsPerPoll: 0 })).toThrow(ConnectorError)
    expect(() => new ConnectorLoop({ window: { maxAgeMs: 0 } })).toThrow(ConnectorError)
    expect(() => new ConnectorLoop({ dedupeTtlMs: -1 })).toThrow(ConnectorError)
  })
})
