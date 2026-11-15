import { describe, expect, test } from 'bun:test'
import { NudgeInbox, nudgeIdFor, type Nudge } from '../src/index.js'

const NOW = 50_000

function nudge(overrides: Partial<Nudge> = {}): Nudge {
  const dedupeKey = overrides.dedupeKey ?? 'key-1'
  return {
    id: nudgeIdFor(dedupeKey),
    ruleId: 'meeting-without-prep',
    connectorId: 'calendar-main',
    priority: 'high',
    title: 'Prep for "Q3 planning review"',
    body: 'Starts in 45 minutes.',
    createdAt: NOW,
    sourceItemIds: ['evt_1'],
    dedupeKey,
    ...overrides,
  }
}

describe('NudgeInbox', () => {
  test('records a nudge unread and counts it', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    const { record, duplicate } = await inbox.put(nudge())
    expect(duplicate).toBe(false)
    expect(record.status).toBe('unread')
    expect(record.notifiedAt).toBeUndefined()
    expect(await inbox.unreadCount()).toBe(1)
    expect(await inbox.unreadCount('gmail-main')).toBe(0)
  })

  test('the list is newest first and filters by status, connector and time', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    await inbox.put(nudge({ dedupeKey: 'a', createdAt: NOW - 3_000 }))
    await inbox.put(nudge({ dedupeKey: 'b', createdAt: NOW - 2_000, connectorId: 'gmail-main' }))
    await inbox.put(nudge({ dedupeKey: 'c', createdAt: NOW - 1_000 }))
    await inbox.markRead(nudgeIdFor('c'), NOW)

    expect((await inbox.list()).map((record) => record.dedupeKey)).toEqual(['c', 'b', 'a'])
    expect((await inbox.list({ status: 'unread' })).map((record) => record.dedupeKey)).toEqual([
      'b',
      'a',
    ])
    expect((await inbox.list({ connectorId: 'gmail-main' })).map((record) => record.dedupeKey)).toEqual([
      'b',
    ])
    expect((await inbox.list({ since: NOW - 2_500 })).map((record) => record.dedupeKey)).toEqual([
      'c',
      'b',
    ])
    expect((await inbox.list({ limit: 1 })).map((record) => record.dedupeKey)).toEqual(['c'])
    expect(await inbox.unreadCount()).toBe(2)
  })

  test('read, notified, dismissed, rejected and acted are durable transitions', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    await inbox.put(nudge({ dedupeKey: 'one' }))
    const id = nudgeIdFor('one')

    expect((await inbox.markNotified(id, NOW + 1)).notifiedAt).toBe(NOW + 1)
    expect(await inbox.heldNotifications()).toHaveLength(0)
    expect((await inbox.markRead(id, NOW + 2)).readAt).toBe(NOW + 2)
    expect((await inbox.markRejected(id, 'user:ada', NOW + 3)).status).toBe('rejected')
    expect((await inbox.markActed(id, 'user:ada', NOW + 4)).status).toBe('acted')

    await inbox.put(nudge({ dedupeKey: 'two' }))
    expect((await inbox.dismiss(nudgeIdFor('two'), NOW + 5)).status).toBe('dismissed')
  })

  test('held notifications are the unread, never-notified rows, oldest first', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    await inbox.put(nudge({ dedupeKey: 'new', createdAt: NOW }))
    await inbox.put(nudge({ dedupeKey: 'old', createdAt: NOW - 10_000 }))
    await inbox.put(nudge({ dedupeKey: 'notified', createdAt: NOW - 5_000 }))
    await inbox.markNotified(nudgeIdFor('notified'), NOW)

    expect((await inbox.heldNotifications()).map((record) => record.dedupeKey)).toEqual([
      'old',
      'new',
    ])
  })

  test('an unknown id is a typed error', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    await expect(inbox.markRead('missing')).rejects.toThrow('No nudge with that id')
  })

  test('a nudge with no title or body is refused', async () => {
    const inbox = new NudgeInbox({ now: () => NOW })
    await expect(inbox.put(nudge({ title: '   ' }))).rejects.toThrow('non-empty bounded title')
  })

  test('the per-connector cap evicts terminal rows before unread ones', async () => {
    const inbox = new NudgeInbox({ now: () => NOW, maxPerConnector: 3 })
    await inbox.put(nudge({ dedupeKey: 'a', createdAt: NOW - 3_000 }))
    await inbox.put(nudge({ dedupeKey: 'b', createdAt: NOW - 2_000 }))
    await inbox.put(nudge({ dedupeKey: 'c', createdAt: NOW - 1_000 }))
    await inbox.markRead(nudgeIdFor('a'), NOW)

    await inbox.put(nudge({ dedupeKey: 'd', createdAt: NOW }))
    expect((await inbox.list()).map((record) => record.dedupeKey).toSorted()).toEqual(['b', 'c', 'd'])
  })

  test('if every row is unread the oldest unread row is dropped to keep the cap', async () => {
    const inbox = new NudgeInbox({ now: () => NOW, maxPerConnector: 2 })
    await inbox.put(nudge({ dedupeKey: 'a', createdAt: NOW - 2_000 }))
    await inbox.put(nudge({ dedupeKey: 'b', createdAt: NOW - 1_000 }))
    await inbox.put(nudge({ dedupeKey: 'c', createdAt: NOW }))
    expect((await inbox.list()).map((record) => record.dedupeKey).toSorted()).toEqual(['b', 'c'])
  })

  test('an injected store is used, so a host can back the inbox with a table', async () => {
    const saved: string[] = []
    const store = {
      save(record: { id: string }): void {
        saved.push(record.id)
      },
      remove(): void {},
      list(): readonly never[] {
        return []
      },
    }
    const inbox = new NudgeInbox({ store, now: () => NOW })
    await inbox.put(nudge({ dedupeKey: 'table' }))
    expect(saved).toEqual([nudgeIdFor('table')])
  })
})
