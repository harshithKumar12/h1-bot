import type { ConnectorPort } from '@h1bot/contracts'
import { ConnectorError } from './errors.js'
import { mapCalendarEvent, mapGmailMessage } from './items.js'
import { assertReadOnlyScopes, READ_ONLY_SCOPES, resolveTool } from './scopes.js'
import type { ConnectorItem, ConnectorSource, PollConnector, PollRequest, PollResult } from './types.js'
import { isRecord } from './util.js'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_CURSOR = 1_024
const DAY_MS = 24 * 60 * 60 * 1_000

export interface McpConnectorOptions {
  /** Matches a `ConnectorSpec.id` in the user's connector registry. */
  readonly connectorId: string
  /** The registry/invocation port. Credentials live behind it, not here. */
  readonly port: ConnectorPort
  /** Defaults to the single read-only scope for the source. */
  readonly scopes?: readonly string[]
  /** Defaults to the source's read-only list tool; anything else is refused. */
  readonly tool?: string
  /** The user's address, used to classify inbound vs outbound mail. */
  readonly userEmail?: string
  /** Calendar only: how far ahead to fetch. Default 2 days. */
  readonly horizonMs?: number
}

function assertConnectorId(connectorId: string): string {
  if (typeof connectorId !== 'string' || !ID_PATTERN.test(connectorId)) {
    throw new ConnectorError('invalid_connector', 'connectorId is not a valid connector id', {
      connectorId: typeof connectorId === 'string' ? connectorId.slice(0, 128) : typeof connectorId,
    })
  }
  return connectorId
}

/**
 * Call one read-only tool through `ConnectorPort`. A failed call becomes a
 * typed error with ids only: the provider's message, URL and payload are never
 * copied into it, so an error log cannot leak mailbox data or a token.
 */
async function callReadTool(
  port: ConnectorPort,
  connectorId: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  let output: unknown
  try {
    const result = await port.call({ connectorId, tool, input })
    if (!result.ok) {
      throw new ConnectorError('connector_failed', 'The connector call reported a failure', {
        connectorId,
        tool,
      })
    }
    output = result.output
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    throw new ConnectorError('connector_failed', 'The connector call could not be completed', {
      connectorId,
      tool,
    })
  }
  return output
}

interface PayloadRows {
  readonly rows: readonly unknown[]
  readonly cursor: string | null
}

function readRows(output: unknown, connectorId: string, tool: string): PayloadRows {
  const list = Array.isArray(output)
    ? output
    : isRecord(output)
      ? (Array.isArray(output.messages)
          ? output.messages
          : Array.isArray(output.items)
            ? output.items
            : Array.isArray(output.events)
              ? output.events
              : undefined)
      : undefined
  if (list === undefined) {
    throw new ConnectorError('connector_failed', 'The connector returned an unexpected payload', {
      connectorId,
      tool,
    })
  }
  const rawCursor = isRecord(output)
    ? (output.nextPageToken ?? output.nextCursor ?? output.pageToken)
    : undefined
  const cursor =
    typeof rawCursor === 'string' && rawCursor !== '' && rawCursor.length <= MAX_CURSOR
      ? rawCursor
      : null
  return { rows: list, cursor }
}

function boundedItems(
  rows: readonly unknown[],
  limit: number,
  map: (row: unknown) => ConnectorItem | null,
): readonly ConnectorItem[] {
  const items: ConnectorItem[] = []
  for (const row of rows) {
    if (items.length >= limit) break
    const item = map(row)
    if (item !== null) items.push(item)
  }
  return Object.freeze(items)
}

/**
 * Gmail over MCP: one `gmail_list_messages` call per poll, metadata only. The
 * user's OAuth credential is resolved by the connector behind `ConnectorPort`;
 * this class never sees, stores or logs it.
 */
export class GmailConnector implements PollConnector {
  readonly source: ConnectorSource = 'gmail'
  readonly mode = 'poll' as const
  readonly id: string
  readonly scopes: readonly string[]
  readonly tool: string
  private readonly port: ConnectorPort
  private readonly userEmail: string | undefined

  constructor(options: McpConnectorOptions) {
    this.id = assertConnectorId(options.connectorId)
    this.port = options.port
    this.scopes = assertReadOnlyScopes('gmail', options.scopes ?? READ_ONLY_SCOPES.gmail)
    this.tool = resolveTool('gmail', options.tool)
    this.userEmail = options.userEmail
  }

  async poll(request: PollRequest): Promise<PollResult> {
    const input: Record<string, unknown> = {
      query: `after:${Math.max(0, Math.floor(request.since / 1_000))}`,
      maxResults: request.limit,
    }
    if (request.cursor !== null) input.pageToken = request.cursor

    const output = await callReadTool(this.port, this.id, this.tool, input)
    const { rows, cursor } = readRows(output, this.id, this.tool)
    const items = boundedItems(rows, request.limit, (row) =>
      mapGmailMessage(row, {
        connectorId: this.id,
        now: request.now,
        ...(this.userEmail === undefined ? {} : { userEmail: this.userEmail }),
      }),
    )
    return { items, cursor }
  }
}

/**
 * Calendar over MCP: one `calendar_list_events` call per poll. It asks for the
 * rolling window (`since` → now + horizon) so a meeting that is about to start
 * is in the same batch as the emails that might be its prep.
 */
export class CalendarConnector implements PollConnector {
  readonly source: ConnectorSource = 'calendar'
  readonly mode = 'poll' as const
  readonly id: string
  readonly scopes: readonly string[]
  readonly tool: string
  private readonly port: ConnectorPort
  private readonly horizonMs: number

  constructor(options: McpConnectorOptions) {
    this.id = assertConnectorId(options.connectorId)
    this.port = options.port
    this.scopes = assertReadOnlyScopes('calendar', options.scopes ?? READ_ONLY_SCOPES.calendar)
    this.tool = resolveTool('calendar', options.tool)
    const horizonMs = options.horizonMs ?? 2 * DAY_MS
    if (!Number.isFinite(horizonMs) || horizonMs <= 0 || horizonMs > 30 * DAY_MS) {
      throw new ConnectorError('invalid_config', 'CalendarConnector.horizonMs must be 1..30 days')
    }
    this.horizonMs = horizonMs
  }

  async poll(request: PollRequest): Promise<PollResult> {
    const timeMin = Math.max(request.since, request.now - DAY_MS)
    const input: Record<string, unknown> = {
      timeMin: new Date(timeMin).toISOString(),
      timeMax: new Date(request.now + this.horizonMs).toISOString(),
      maxResults: request.limit,
      singleEvents: true,
      orderBy: 'startTime',
    }
    if (request.cursor !== null) input.pageToken = request.cursor

    const output = await callReadTool(this.port, this.id, this.tool, input)
    const { rows, cursor } = readRows(output, this.id, this.tool)
    const items = boundedItems(rows, request.limit, (row) =>
      mapCalendarEvent(row, { connectorId: this.id, now: request.now }),
    )
    return { items, cursor }
  }
}
