import type { ConnectorItem } from './types.js'
import {
  boundedSnippet,
  boundedTitle,
  canonicalEmail,
  emailFromHeader,
  emailList,
  isRecord,
  toEpochMs,
} from './util.js'

export interface ItemMapOptions {
  readonly connectorId: string
  /** The user's own address, used to tell inbound from outbound. */
  readonly userEmail?: string
  readonly now: number
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!Array.isArray(headers)) return undefined
  for (const entry of headers) {
    if (!isRecord(entry)) continue
    if (typeof entry.name !== 'string' || entry.name.toLowerCase() !== name) continue
    if (typeof entry.value === 'string') return entry.value
  }
  return undefined
}

function stringList(value: unknown, max = 50): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const values: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') continue
    if (values.includes(entry)) continue
    values.push(entry.slice(0, 64))
    if (values.length >= max) break
  }
  return values.length === 0 ? undefined : values
}

/**
 * Map one Gmail message from an MCP tool result. It accepts the two shapes MCP
 * Gmail servers commonly return: flat fields (`subject`, `from`, `to`) or the
 * Gmail API `payload.headers` array. Anything else is ignored.
 *
 * Bodies and attachments are not read at all; only the subject, addresses,
 * snippet, labels and timestamp are kept.
 */
export function mapGmailMessage(raw: unknown, options: ItemMapOptions): ConnectorItem | null {
  if (!isRecord(raw)) return null
  const externalId = typeof raw.id === 'string' ? raw.id : undefined
  if (externalId === undefined || externalId === '' || externalId.length > 256) return null

  const payload = isRecord(raw.payload) ? raw.payload : undefined
  const headers = payload?.headers
  const subject =
    boundedTitle(raw.subject) ??
    boundedTitle(headerValue(headers, 'subject'))
  if (subject === undefined) return null

  const fromHeader = raw.from ?? headerValue(headers, 'from')
  const from = emailFromHeader(fromHeader)
  const to =
    emailList(raw.to) ??
    emailList(headerValue(headers, 'to')) ??
    emailList(headerValue(headers, 'cc'))
  const labels = stringList(raw.labelIds ?? raw.labels)
  const important =
    raw.important === true ||
    (labels !== undefined && labels.some((label) => label.toUpperCase() === 'IMPORTANT'))

  const receivedAt =
    toEpochMs(raw.internalDate, options.now) ??
    toEpochMs(raw.receivedAt, options.now) ??
    toEpochMs(raw.date, options.now) ??
    toEpochMs(headerValue(headers, 'date'), options.now)
  if (receivedAt === undefined) return null

  const direction = raw.direction === 'outbound' || raw.direction === 'inbound'
    ? raw.direction
    : (labels !== undefined && labels.includes('SENT')) ||
        (options.userEmail !== undefined && from !== undefined && from === options.userEmail)
      ? 'outbound'
      : 'inbound'

  const threadId = typeof raw.threadId === 'string' && raw.threadId !== '' ? raw.threadId.slice(0, 256) : undefined
  const snippet = boundedSnippet(raw.snippet)

  return Object.freeze({
    connectorId: options.connectorId,
    source: 'gmail' as const,
    externalId,
    receivedAt,
    title: subject,
    ...(threadId === undefined ? {} : { threadId }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(labels === undefined ? {} : { labels }),
    direction,
    important,
    ...(snippet === undefined ? {} : { snippet }),
  })
}

function attendeeList(value: unknown, limit = 20): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const addresses: string[] = []
  for (const entry of value) {
    const address = isRecord(entry) ? canonicalEmail(entry.email) : canonicalEmail(entry)
    if (address === undefined || addresses.includes(address)) continue
    addresses.push(address)
    if (addresses.length >= limit) break
  }
  return addresses.length === 0 ? undefined : addresses
}

/**
 * Map one Calendar event. All-day and cancelled events are marked instead of
 * dropped, because a rule may still care; `declined` calendar entries are
 * mapped as cancelled so a meeting the user said no to never becomes a nudge.
 */
export function mapCalendarEvent(raw: unknown, options: ItemMapOptions): ConnectorItem | null {
  if (!isRecord(raw)) return null
  const externalId = typeof raw.id === 'string' ? raw.id : undefined
  if (externalId === undefined || externalId === '' || externalId.length > 256) return null

  const title = boundedTitle(raw.summary) ?? boundedTitle(raw.title)
  if (title === undefined) return null

  const start = isRecord(raw.start) ? raw.start : undefined
  const end = isRecord(raw.end) ? raw.end : undefined
  const allDay = typeof start?.date === 'string' && start.date.trim() !== ''
  const startsAt = toEpochMs(start?.dateTime ?? start?.date, options.now)
  if (startsAt === undefined) return null
  const endsAt = toEpochMs(end?.dateTime ?? end?.date, options.now)
  if (endsAt !== undefined && endsAt < startsAt) return null

  const attendees = attendeeList(raw.attendees)
  const declinedByUser =
    Array.isArray(raw.attendees) &&
    raw.attendees.some(
      (entry) => isRecord(entry) && entry.self === true && entry.responseStatus === 'declined',
    )
  const cancelled = raw.status === 'cancelled' || declinedByUser
  const free = raw.transparency === 'transparent'

  return Object.freeze({
    connectorId: options.connectorId,
    source: 'calendar' as const,
    externalId,
    receivedAt: options.now,
    title,
    startsAt,
    ...(endsAt === undefined ? {} : { endsAt }),
    ...(attendees === undefined ? {} : { attendees }),
    cancelled,
    allDay,
    free,
  })
}
