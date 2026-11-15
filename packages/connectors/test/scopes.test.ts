import { describe, expect, test } from 'bun:test'
import { InMemoryConnectors } from '@h1bot/contracts'
import {
  assertReadOnlyScopes,
  assertReadTool,
  CalendarConnector,
  ConnectorError,
  DEFAULT_RATE_LIMITS,
  GmailConnector,
  RATE_LIMIT_CEILING,
  READ_ONLY_SCOPES,
  resolveRateLimit,
  resolveTool,
} from '../src/index.js'

function connectorPort(): InMemoryConnectors {
  return new InMemoryConnectors({ now: () => 1_000 })
}

describe('read-only scopes', () => {
  test('the canonical read-only scopes are accepted and deduplicated', () => {
    expect(assertReadOnlyScopes('gmail', READ_ONLY_SCOPES.gmail)).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
    ])
    const doubled = assertReadOnlyScopes('calendar', [
      READ_ONLY_SCOPES.calendar[0] as string,
      READ_ONLY_SCOPES.calendar[0] as string,
    ])
    expect(doubled).toHaveLength(1)
  })

  test('a write scope is refused before the connector exists', () => {
    for (const scope of [
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.send',
      'https://mail.google.com/',
      'https://www.googleapis.com/auth/calendar.events',
    ]) {
      try {
        assertReadOnlyScopes(scope.includes('calendar') ? 'calendar' : 'gmail', [scope])
        throw new Error('expected a refusal')
      } catch (error) {
        expect(error).toBeInstanceOf(ConnectorError)
        expect((error as ConnectorError).code).toBe('scope_denied')
      }
    }
  })

  test('a connector without a scope is refused', () => {
    expect(() => assertReadOnlyScopes('gmail', [])).toThrow(ConnectorError)
  })

  test('only the allow-listed read tools are callable', () => {
    expect(assertReadTool('gmail', 'gmail_list_messages')).toBe('gmail_list_messages')
    expect(resolveTool('calendar')).toBe('calendar_list_events')
    for (const tool of ['gmail_send_message', 'gmail_modify_message', 'gmail_delete_message']) {
      try {
        assertReadTool('gmail', tool)
        throw new Error('expected a refusal')
      } catch (error) {
        expect((error as ConnectorError).code).toBe('tool_denied')
      }
    }
  })

  test('a connector cannot be constructed with a write tool or write scope', () => {
    const port = connectorPort()
    expect(
      () =>
        new GmailConnector({
          connectorId: 'gmail-main',
          port,
          tool: 'gmail_send_message',
        }),
    ).toThrow(ConnectorError)
    expect(
      () =>
        new CalendarConnector({
          connectorId: 'calendar-main',
          port,
          scopes: ['https://www.googleapis.com/auth/calendar'],
        }),
    ).toThrow(ConnectorError)
    expect(() => new GmailConnector({ connectorId: 'bad id', port })).toThrow(ConnectorError)
  })
})

describe('rate-limit configuration', () => {
  test('defaults are quiet and a per-connector override may narrow or widen within the ceiling', () => {
    expect(resolveRateLimit('gmail')).toEqual(DEFAULT_RATE_LIMITS.gmail)
    expect(resolveRateLimit('gmail', { calls: 2, minIntervalMs: 10_000 })).toEqual({
      calls: 2,
      windowMs: 60_000,
      minIntervalMs: 10_000,
    })
    expect(resolveRateLimit('gmail', { calls: RATE_LIMIT_CEILING.gmail.calls }).calls).toBe(
      RATE_LIMIT_CEILING.gmail.calls,
    )
  })

  test('an override above the ceiling or below the minimum window is refused', () => {
    expect(() => resolveRateLimit('gmail', { calls: RATE_LIMIT_CEILING.gmail.calls + 1 })).toThrow(
      ConnectorError,
    )
    expect(() => resolveRateLimit('gmail', { windowMs: 500 })).toThrow(ConnectorError)
    expect(() => resolveRateLimit('gmail', { minIntervalMs: 120_000, windowMs: 60_000 })).toThrow(
      ConnectorError,
    )
    expect(() => resolveRateLimit('gmail', { calls: 1.5 })).toThrow(ConnectorError)
  })
})
