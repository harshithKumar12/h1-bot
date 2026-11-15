import { describe, expect, test } from 'bun:test'
import {
  ConnectorLoop,
  InMemoryCursorStore,
  type CursorStore,
  type PollResult,
} from '../src/index.js'
import { FakePollConnector, clock, eventItem } from './helpers.js'

const FLAG_ON = { connectors: true }

describe('resume cursors', () => {
  test('the default in-memory store carries the previous page into the next tick', async () => {
    const events = clock()
    const connector = new FakePollConnector('gmail-main', 'gmail', [
      { items: [], cursor: 'page-2' },
      { items: [], cursor: null },
    ])
    const loop = new ConnectorLoop({
      connectors: [connector],
      now: events.now,
      flags: FLAG_ON,
    })

    await loop.runOnce()
    // Past the per-connector minimum interval, so the second tick really polls.
    events.advance(10_000)
    await loop.runOnce()
    expect(connector.requests.map((request) => request.cursor)).toEqual([null, 'page-2'])
  })

  test('every read and write goes through the injected store', async () => {
    const events = clock()
    const batches: PollResult[] = [
      { items: [eventItem()], cursor: 'page-2' },
      { items: [eventItem()], cursor: 'page-3' },
    ]
    const connector = new FakePollConnector('calendar-main', 'calendar', batches)
    const writes: Array<readonly [string, string | null]> = []
    const store: CursorStore = {
      get: () => 'stored-page',
      set: (connectorId, cursor) => {
        writes.push([connectorId, cursor])
      },
    }
    const loop = new ConnectorLoop({
      connectors: [connector],
      cursors: store,
      now: events.now,
      flags: FLAG_ON,
    })

    await loop.runOnce()
    expect(connector.requests[0]?.cursor).toBe('stored-page')
    expect(writes).toEqual([['calendar-main', 'page-2']])
  })

  test('the in-memory store returns null for a connector it has never seen', () => {
    const store = new InMemoryCursorStore()
    expect(store.get('gmail-main')).toBeNull()
    store.set('gmail-main', 'page-9')
    expect(store.get('gmail-main')).toBe('page-9')
    store.set('gmail-main', null)
    expect(store.get('gmail-main')).toBeNull()
  })
})
