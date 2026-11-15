import { describe, expect, test } from 'bun:test'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NotificationMessage } from '@h1bot/contracts'
import {
  READ_ONLY_SCOPES,
  type ConnectorItem,
  type ConnectorSource,
  type NudgeRule,
  type PollConnector,
  type PollRequest,
  type PollResult,
} from '../../connectors/src/index.js'
import type { ConnectorInboxView, ConnectorTickResult } from '../src/index.js'
import { createTestServer, type TestServer } from './helpers.js'

const MINUTE = 60_000
const FIXED_NOW = Date.UTC(2026, 10, 15, 9, 0, 0)

const EVENT: ConnectorItem = {
  connectorId: 'calendar-main',
  source: 'calendar',
  externalId: 'evt_100',
  receivedAt: FIXED_NOW,
  title: 'Q3 planning review',
  startsAt: FIXED_NOW + 45 * MINUTE,
  endsAt: FIXED_NOW + 75 * MINUTE,
  attendees: ['ada@example.test', 'user@example.test'],
  cancelled: false,
  allDay: false,
  free: false,
}

/** One nudge per event; deterministic so the test never depends on rule tuning. */
const NUDGE_EVERY_EVENT: NudgeRule = {
  id: 'test-prep',
  sources: ['calendar'],
  evaluate(item) {
    return {
      ruleId: 'test-prep',
      priority: 'normal',
      title: item.title,
      body: 'Ask for the deck before the meeting.',
      sourceItemIds: [item.externalId],
      dedupeKey: `test-prep:${item.externalId}`,
    }
  },
}

/**
 * Page 1 hands back a cursor; every later page keeps that cursor. The recorded
 * requests show whether a restarted loop resumed at the stored page or started
 * from the beginning again.
 */
class PagedCalendarConnector implements PollConnector {
  readonly mode = 'poll' as const
  readonly source: ConnectorSource = 'calendar'
  readonly scopes = READ_ONLY_SCOPES.calendar
  readonly requests: PollRequest[] = []

  constructor(readonly id = 'calendar-main') {}

  async poll(request: PollRequest): Promise<PollResult> {
    this.requests.push(request)
    return { items: [EVENT], cursor: request.cursor ?? 'page-2' }
  }
}

interface Fixture {
  readonly dir: string
  readonly dbPath: string
  readonly toasts: NotificationMessage[]
}

/**
 * A file-backed database. Bun's SQLite driver keeps the file mapped after
 * `close()` on Windows, so a test-local data directory cannot be deleted again;
 * it is left for the OS temp cleaner rather than failing the assertions.
 */
function fileFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-connectors-'))
  return { dir, dbPath: join(dir, 'h1bot.db'), toasts: [] }
}

function connectorOptions(fixture: Fixture, connector: PagedCalendarConnector) {
  return {
    dataDir: fixture.dir,
    dbPath: fixture.dbPath,
    keepDataDir: true,
    now: FIXED_NOW,
    connectors: [connector],
    connectorRules: [NUDGE_EVERY_EVENT],
    featureFlags: { connectors: true },
    desktopToast: (message: NotificationMessage) => {
      fixture.toasts.push(message)
    },
  } as const
}

async function boot(
  fixture: Fixture,
  connector: PagedCalendarConnector,
): Promise<TestServer> {
  return createTestServer(connectorOptions(fixture, connector))
}

describe('the wired connector loop (FB9)', () => {
  test('a restart resumes the cursor and adds no nudge and no delivery', async () => {
    const fixture = fileFixture()

    // ---- first process: one tick, one nudge, one delivery -------------------
    const first = new PagedCalendarConnector()
    const firstServer = await boot(fixture, first)

    const tick1 = await firstServer.json<ConnectorTickResult>('POST', '/api/connectors/tick')
    expect(tick1.enabled).toBe(true)
    expect(tick1.ticked).toBe(true)
    expect(tick1.reports[0]).toMatchObject({ status: 'polled', fetched: 1, nudges: 1, delivered: 1 })
    expect(first.requests[0]?.cursor).toBeNull()

    const inbox1 = await firstServer.json<ConnectorInboxView>('GET', '/api/connectors/inbox')
    expect(inbox1.enabled).toBe(true)
    expect(inbox1.unread).toBe(1)
    expect(inbox1.nudges).toHaveLength(1)
    const nudge = inbox1.nudges[0]
    if (nudge === undefined) throw new Error('expected one nudge')
    expect(nudge.notifiedAt).toBe(FIXED_NOW)
    expect(fixture.toasts).toHaveLength(1)
    expect(fixture.toasts[0]?.dedupeKey).toBe(nudge.id)

    // The state really is rows, not process memory.
    expect(
      firstServer.runtime.database.all<{ key: string }>('SELECT key FROM connector_dedupe'),
    ).toHaveLength(1)
    expect(
      firstServer.runtime.database.all<{ cursor: string }>('SELECT cursor FROM connector_cursors'),
    ).toEqual([{ cursor: 'page-2' }])
    await firstServer.close()

    // ---- second process: same database file, same input ---------------------
    const second = new PagedCalendarConnector()
    const secondServer = await boot(fixture, second)

    // A real restart, not a shared store: the file is on disk, the first
    // server's runtime (and its SQLite connection) is closed above, and this is
    // a second, distinct runtime handle opening the *same* path - so the inbox
    // row is readable here before this server has ticked even once.
    expect(statSync(fixture.dbPath).size).toBeGreaterThan(0)
    expect(secondServer.runtime).not.toBe(firstServer.runtime)
    const beforeTick = await secondServer.json<ConnectorInboxView>('GET', '/api/connectors/inbox')
    expect(beforeTick.nudges).toHaveLength(1)

    const tick2 = await secondServer.json<ConnectorTickResult>('POST', '/api/connectors/tick')
    // The stored cursor was used: the poll did not start from page 1 again.
    expect(second.requests[0]?.cursor).toBe('page-2')
    expect(tick2.reports[0]).toMatchObject({
      status: 'polled',
      fetched: 1,
      nudges: 0,
      duplicates: 1,
      delivered: 0,
    })

    const inbox2 = await secondServer.json<ConnectorInboxView>('GET', '/api/connectors/inbox')
    expect(inbox2.nudges).toHaveLength(1)
    expect(inbox2.nudges[0]?.id).toBe(nudge.id)
    expect(inbox2.nudges[0]?.notifiedAt).toBe(FIXED_NOW)
    // Nothing was delivered a second time after the restart.
    expect(fixture.toasts).toHaveLength(1)
    await secondServer.close()
  })

  test('with the connectors flag off the tick fetches nothing and the inbox is empty', async () => {
    const connector = new PagedCalendarConnector()
    const toasts: NotificationMessage[] = []
    const server = await createTestServer({
      now: FIXED_NOW,
      connectors: [connector],
      connectorRules: [NUDGE_EVERY_EVENT],
      desktopToast: (message) => {
        toasts.push(message)
      },
    })

    const tick = await server.json<ConnectorTickResult>('POST', '/api/connectors/tick')
    expect(tick).toEqual({ enabled: false, ticked: false, reports: [], delivered: 0 })
    expect(connector.requests).toHaveLength(0)

    const inbox = await server.json<ConnectorInboxView>('GET', '/api/connectors/inbox')
    expect(inbox).toEqual({ enabled: false, unread: 0, nudges: [] })
    expect(toasts).toHaveLength(0)
    await server.close()
  })

  test('the inbox route filters by status and rejects an unknown one', async () => {
    const fixture = fileFixture()
    const server = await boot(fixture, new PagedCalendarConnector())
    await server.json<ConnectorTickResult>('POST', '/api/connectors/tick')

    const unread = await server.json<ConnectorInboxView>(
      'GET',
      '/api/connectors/inbox?status=unread&limit=10',
    )
    expect(unread.nudges).toHaveLength(1)
    const read = await server.json<ConnectorInboxView>('GET', '/api/connectors/inbox?status=read')
    expect(read.nudges).toHaveLength(0)

    const response = await server.request('GET', '/api/connectors/inbox?status=archived')
    expect(response.status).toBe(400)
    await server.close()
  })
})
