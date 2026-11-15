import { describe, expect, test } from 'bun:test'
import type { ConnectorCall } from '@h1bot/contracts'
import { InMemoryConnectors } from '@h1bot/contracts'
import {
  CalendarConnector,
  ConnectorError,
  mapCalendarEvent,
  READ_ONLY_SCOPES,
} from '../src/index.js'
import { BASE_TIME } from './helpers.js'

async function portWith(handler: (call: ConnectorCall) => unknown): Promise<InMemoryConnectors> {
  const port = new InMemoryConnectors({ now: () => BASE_TIME, onCall: handler })
  await port.save({
    id: 'calendar-main',
    name: 'Calendar',
    kind: 'mcp',
    enabled: true,
    tools: ['calendar_list_events'],
    secretKeys: ['connector.calendar.oauth'],
  })
  return port
}

const now = BASE_TIME

describe('Calendar event mapping', () => {
  test('a timed event becomes a metadata-only item', () => {
    const item = mapCalendarEvent(
      {
        id: 'evt_1',
        summary: 'Q3 planning',
        start: { dateTime: new Date(now + 30 * 60_000).toISOString() },
        end: { dateTime: new Date(now + 60 * 60_000).toISOString() },
        attendees: [
          { email: 'Ada@Example.test', responseStatus: 'accepted' },
          { email: 'ada@example.test' },
          { email: 'bad' },
          { email: 'bob@example.test', responseStatus: 'declined' },
        ],
        description: 'THIS DESCRIPTION IS NOT KEPT',
        location: 'Room 4',
      },
      { connectorId: 'calendar-main', now },
    )
    expect(item?.title).toBe('Q3 planning')
    expect(item?.startsAt).toBe(now + 30 * 60_000)
    expect(item?.endsAt).toBe(now + 60 * 60_000)
    expect(item?.attendees).toEqual(['ada@example.test', 'bob@example.test'])
    expect(item?.cancelled).toBe(false)
    expect(item?.allDay).toBe(false)
    expect(item?.free).toBe(false)
    expect(JSON.stringify(item)).not.toContain('THIS DESCRIPTION IS NOT KEPT')
  })

  test('all-day, cancelled, free and declined events are marked, not invented', () => {
    const allDay = mapCalendarEvent(
      { id: 'e1', summary: 'Holiday', start: { date: '2026-11-15' } },
      { connectorId: 'calendar-main', now },
    )
    expect(allDay?.allDay).toBe(true)
    expect(allDay?.startsAt).toBe(Date.parse('2026-11-15T00:00:00.000Z'))

    const cancelled = mapCalendarEvent(
      { id: 'e2', summary: 'Cancelled', status: 'cancelled', start: { dateTime: new Date(now).toISOString() } },
      { connectorId: 'calendar-main', now },
    )
    expect(cancelled?.cancelled).toBe(true)

    const declined = mapCalendarEvent(
      {
        id: 'e3',
        summary: 'Declined',
        start: { dateTime: new Date(now).toISOString() },
        attendees: [{ email: 'user@example.test', self: true, responseStatus: 'declined' }],
      },
      { connectorId: 'calendar-main', now },
    )
    expect(declined?.cancelled).toBe(true)

    const free = mapCalendarEvent(
      {
        id: 'e4',
        summary: 'Focus block',
        transparency: 'transparent',
        start: { dateTime: new Date(now).toISOString() },
      },
      { connectorId: 'calendar-main', now },
    )
    expect(free?.free).toBe(true)
  })

  test('control characters are stripped and a title fallback is accepted', () => {
    const item = mapCalendarEvent(
      {
        id: 'e5',
        title: 'Design\treview\u0007',
        start: { dateTime: new Date(now).toISOString() },
      },
      { connectorId: 'calendar-main', now },
    )
    expect(item?.title).toBe('Design review')
  })

  test('bad events are dropped', () => {
    for (const raw of [
      null,
      {},
      { id: 'e6' },
      { id: 'e7', summary: 'No start' },
      { id: 'e8', summary: 'Bad start', start: { dateTime: 'not-a-date' } },
      { id: 'e9', summary: 'Ends before start', start: { dateTime: new Date(now).toISOString() }, end: { dateTime: new Date(now - 1_000).toISOString() } },
      { id: '', summary: 'No id', start: { dateTime: new Date(now).toISOString() } },
    ]) {
      expect(mapCalendarEvent(raw, { connectorId: 'calendar-main', now })).toBeNull()
    }
  })
})

describe('CalendarConnector over ConnectorPort', () => {
  test('asks for the rolling window with the read-only tool', async () => {
    const calls: ConnectorCall[] = []
    const port = await portWith((call) => {
      calls.push(call)
      return {
        items: [
          {
            id: 'evt_1',
            summary: 'Q3 planning',
            start: { dateTime: new Date(now + 30 * 60_000).toISOString() },
          },
        ],
        nextPageToken: 'next-page',
      }
    })
    const connector = new CalendarConnector({ connectorId: 'calendar-main', port, horizonMs: 3_600_000 })
    const result = await connector.poll({
      cursor: null,
      limit: 8,
      since: now - 1_000,
      now,
    })

    expect(result.items).toHaveLength(1)
    expect(result.cursor).toBe('next-page')
    expect(calls[0]?.tool).toBe('calendar_list_events')
    expect(calls[0]?.input).toMatchObject({
      maxResults: 8,
      singleEvents: true,
      orderBy: 'startTime',
      timeMin: new Date(now - 1_000).toISOString(),
      timeMax: new Date(now + 3_600_000).toISOString(),
    })
    expect(connector.scopes).toEqual(READ_ONLY_SCOPES.calendar)
  })

  test('a refused call is a connector_failed error', async () => {
    const port: InMemoryConnectors = await portWith(() => {
      throw new Error('calendar quota exceeded for token=abc')
    })
    const connector = new CalendarConnector({ connectorId: 'calendar-main', port })
    try {
      await connector.poll({ cursor: null, limit: 5, since: now - 1, now })
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as ConnectorError).code).toBe('connector_failed')
      expect((error as ConnectorError).message).not.toContain('quota')
    }
  })

  test('the horizon is validated', () => {
    const port = new InMemoryConnectors({ now: () => now })
    expect(() => new CalendarConnector({ connectorId: 'calendar-main', port, horizonMs: 0 })).toThrow(
      ConnectorError,
    )
    expect(
      () => new CalendarConnector({ connectorId: 'calendar-main', port, horizonMs: 31 * 86_400_000 }),
    ).toThrow(ConnectorError)
  })
})
