import { describe, expect, test } from 'bun:test'
import type { ConnectorCall, ConnectorPort, ConnectorResult } from '@h1bot/contracts'
import { InMemoryConnectors } from '@h1bot/contracts'
import {
  ConnectorError,
  failureLabel,
  GmailConnector,
  mapGmailMessage,
  READ_ONLY_SCOPES,
} from '../src/index.js'
import { BASE_TIME } from './helpers.js'

async function portWith(
  handler: (call: ConnectorCall) => unknown,
  tools: readonly string[] = ['gmail_list_messages'],
): Promise<InMemoryConnectors> {
  const port = new InMemoryConnectors({ now: () => BASE_TIME, onCall: handler })
  await port.save({
    id: 'gmail-main',
    name: 'Gmail',
    kind: 'mcp',
    enabled: true,
    tools: [...tools],
    secretKeys: ['connector.gmail.oauth'],
  })
  return port
}

function request(overrides: { cursor?: string | null; limit?: number; since?: number } = {}) {
  return {
    cursor: overrides.cursor ?? null,
    limit: overrides.limit ?? 10,
    since: overrides.since ?? BASE_TIME - 86_400_000,
    now: BASE_TIME,
  }
}

describe('Gmail message mapping', () => {
  test('flat MCP fields become a bounded, metadata-only item', () => {
    const item = mapGmailMessage(
      {
        id: 'msg_1',
        threadId: 'thread_1',
        subject: '  Q3   planning\nnotes  ',
        from: 'Ada Lovelace <ada@example.test>',
        to: ['user@example.test', 'user@example.test', 'not-an-email'],
        snippet: 'Please review\u0000 before Monday',
        labelIds: ['INBOX', 'IMPORTANT'],
        internalDate: String(BASE_TIME),
        body: 'THIS BODY MUST NOT BE KEPT',
        attachments: [{ id: 'a1', name: 'plan.pdf' }],
      },
      { connectorId: 'gmail-main', now: BASE_TIME },
    )

    expect(item).not.toBeNull()
    expect(item?.title).toBe('Q3 planning notes')
    expect(item?.from).toBe('ada@example.test')
    expect(item?.to).toEqual(['user@example.test'])
    expect(item?.important).toBe(true)
    expect(item?.direction).toBe('inbound')
    expect(item?.snippet).toBe('Please review before Monday')
    expect(JSON.stringify(item)).not.toContain('THIS BODY MUST NOT BE KEPT')
    expect(JSON.stringify(item)).not.toContain('plan.pdf')
  })

  test('the Gmail API payload.headers shape maps too', () => {
    const item = mapGmailMessage(
      {
        id: 'msg_2',
        threadId: 'thread_2',
        labelIds: ['SENT'],
        payload: {
          headers: [
            { name: 'Subject', value: 'Re: contract' },
            { name: 'From', value: 'user@example.test' },
            { name: 'To', value: 'Ada <ada@example.test>, bob@example.test' },
            { name: 'Date', value: new Date(BASE_TIME - 3_600_000).toUTCString() },
          ],
        },
      },
      { connectorId: 'gmail-main', now: BASE_TIME },
    )
    expect(item?.title).toBe('Re: contract')
    expect(item?.direction).toBe('outbound')
    expect(item?.to).toEqual(['ada@example.test', 'bob@example.test'])
    expect(item?.receivedAt).toBe(BASE_TIME - 3_600_000)
  })

  test('the user address decides direction when the provider gives no labels', () => {
    const sent = mapGmailMessage(
      { id: 'm3', subject: 'hello', from: 'User@Example.test', internalDate: BASE_TIME },
      { connectorId: 'gmail-main', now: BASE_TIME, userEmail: 'user@example.test' },
    )
    expect(sent?.direction).toBe('outbound')
    const received = mapGmailMessage(
      { id: 'm4', subject: 'hello', from: 'ada@example.test', internalDate: BASE_TIME },
      { connectorId: 'gmail-main', now: BASE_TIME, userEmail: 'user@example.test' },
    )
    expect(received?.direction).toBe('inbound')
  })

  test('bad rows are dropped, not guessed at', () => {
    for (const raw of [
      null,
      'message',
      {},
      { id: 'm5', internalDate: BASE_TIME },
      { id: 'm6', subject: 'no date' },
      { id: '', subject: 'empty id', internalDate: BASE_TIME },
      { id: 'm7', subject: 'future', internalDate: BASE_TIME + 400 * 24 * 3_600_000 },
    ]) {
      expect(mapGmailMessage(raw, { connectorId: 'gmail-main', now: BASE_TIME })).toBeNull()
    }
  })
})

describe('GmailConnector over ConnectorPort', () => {
  test('polls one read-only tool and carries the page cursor', async () => {
    const calls: ConnectorCall[] = []
    const port = await portWith((call) => {
      calls.push(call)
      return calls.length === 1
        ? {
            messages: [{ id: 'msg_1', subject: 'One', internalDate: BASE_TIME }],
            nextPageToken: 'page-2',
          }
        : { messages: [{ id: 'msg_2', subject: 'Two', internalDate: BASE_TIME }] }
    })
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })

    const first = await connector.poll(request({ limit: 5 }))
    expect(first.items.map((item) => item.externalId)).toEqual(['msg_1'])
    expect(first.cursor).toBe('page-2')
    expect(calls[0]?.tool).toBe('gmail_list_messages')
    expect(calls[0]?.input).toMatchObject({ maxResults: 5 })

    const second = await connector.poll(request({ cursor: first.cursor, limit: 5 }))
    expect(second.items.map((item) => item.externalId)).toEqual(['msg_2'])
    expect(second.cursor).toBeNull()
    expect(calls[1]?.input).toMatchObject({ pageToken: 'page-2' })
  })

  test('a failed call is a typed error that carries no provider message', async () => {
    const port = new InMemoryConnectors({
      now: () => BASE_TIME,
      onCall: () => {
        throw new Error('401 at https://oauth.example.test/?token=super-secret')
      },
    })
    await port.save({
      id: 'gmail-main',
      name: 'Gmail',
      kind: 'mcp',
      enabled: true,
      tools: ['gmail_list_messages'],
    })
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })
    try {
      await connector.poll(request())
      throw new Error('expected a refusal')
    } catch (error) {
      expect(error).toBeInstanceOf(ConnectorError)
      const failure = error as ConnectorError
      expect(failure.code).toBe('connector_failed')
      expect(failure.message).not.toContain('token')
      expect(JSON.stringify(failure.details)).not.toContain('secret')
      expect(failureLabel(failure)).toBe('connector_failed')
    }
  })

  test('a result with ok:false does not leak its error field', async () => {
    const port: ConnectorPort = {
      async list() {
        return []
      },
      async get() {
        return null
      },
      async save(spec) {
        return spec
      },
      async remove() {
        return false
      },
      async status(id) {
        return { connectorId: id, state: 'error', tools: [], checkedAt: BASE_TIME }
      },
      async call(call): Promise<ConnectorResult> {
        return {
          connectorId: call.connectorId,
          tool: call.tool,
          ok: false,
          error: 'upstream said token=super-secret',
          at: BASE_TIME,
        }
      },
    }
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })
    try {
      await connector.poll(request())
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as ConnectorError).code).toBe('connector_failed')
      expect(JSON.stringify(error)).not.toContain('super-secret')
      expect((error as ConnectorError).message).not.toContain('upstream')
    }
  })

  test('an unexpected payload shape is refused', async () => {
    const port = await portWith(() => ({ unexpected: true }))
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })
    await expect(connector.poll(request())).rejects.toThrow(ConnectorError)
  })

  test('the declared scope is the Gmail read-only scope', () => {
    const port = new InMemoryConnectors({ now: () => BASE_TIME })
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })
    expect(connector.scopes).toEqual(READ_ONLY_SCOPES.gmail)
    expect(connector.mode).toBe('poll')
    expect(connector.source).toBe('gmail')
  })

  test('an over-long page token is discarded rather than stored', async () => {
    const port = await portWith(() => ({
      messages: [{ id: 'msg_1', subject: 'One', internalDate: BASE_TIME }],
      nextPageToken: 'x'.repeat(2_000),
    }))
    const connector = new GmailConnector({ connectorId: 'gmail-main', port })
    expect((await connector.poll(request())).cursor).toBeNull()
  })
})
