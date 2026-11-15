import type {
  ConnectorItem,
  ConnectorSource,
  PollConnector,
  PollRequest,
  PollResult,
  PushConnector,
  PushDelivery,
} from '../src/index.js'
import { READ_ONLY_SCOPES } from '../src/index.js'

export const BASE_TIME = Date.UTC(2026, 10, 15, 9, 0, 0)

export interface Clock {
  readonly now: () => number
  advance(ms: number): void
  set(value: number): void
}

export function clock(start: number = BASE_TIME): Clock {
  let current = start
  return {
    now: () => current,
    advance(ms: number): void {
      current += ms
    },
    set(value: number): void {
      current = value
    },
  }
}

/** A poll connector that replays scripted batches and records every request. */
export class FakePollConnector implements PollConnector {
  readonly mode = 'poll' as const
  readonly scopes: readonly string[]
  readonly requests: PollRequest[] = []
  private readonly batches: readonly PollResult[]

  constructor(
    readonly id: string,
    readonly source: ConnectorSource,
    batches: readonly PollResult[],
    options: { scopes?: readonly string[] } = {},
  ) {
    this.batches = batches
    this.scopes = options.scopes ?? READ_ONLY_SCOPES[source]
  }

  async poll(request: PollRequest): Promise<PollResult> {
    this.requests.push(request)
    const index = Math.min(this.requests.length - 1, this.batches.length - 1)
    return this.batches[index] ?? { items: [], cursor: null }
  }
}

/** A push connector that authenticates a shared secret and maps a payload. */
export class FakePushConnector implements PushConnector {
  readonly mode = 'push' as const
  readonly scopes: readonly string[]
  readonly deliveries: PushDelivery[] = []
  private readonly secret: string

  constructor(
    readonly id: string,
    readonly source: ConnectorSource,
    secret: string,
    private readonly map: (payload: unknown, now: number) => readonly ConnectorItem[],
    options: { scopes?: readonly string[] } = {},
  ) {
    this.secret = secret
    this.scopes = options.scopes ?? READ_ONLY_SCOPES[source]
  }

  async accept(delivery: PushDelivery): Promise<PollResult> {
    this.deliveries.push(delivery)
    if (delivery.headers['x-relay-secret'] !== this.secret) {
      throw new Error('unauthorized')
    }
    return { items: this.map(delivery.payload, delivery.now), cursor: null }
  }
}

/** A connector whose poll always fails with a stable error. */
export class ThrowingConnector implements PollConnector {
  readonly mode = 'poll' as const
  readonly scopes: readonly string[]
  calls = 0

  constructor(readonly id: string, readonly source: ConnectorSource) {
    this.scopes = READ_ONLY_SCOPES[source]
  }

  async poll(): Promise<PollResult> {
    this.calls += 1
    throw new Error('mailbox token expired at https://secret.example.test/?token=abc')
  }
}

const HOUR = 60 * 60 * 1_000

export function emailItem(overrides: Partial<ConnectorItem> = {}): ConnectorItem {
  return {
    connectorId: 'gmail-main',
    source: 'gmail',
    externalId: 'msg_1',
    receivedAt: BASE_TIME - 30 * HOUR,
    title: 'Q3 planning notes',
    threadId: 'thread_1',
    from: 'ada@example.test',
    to: ['user@example.test'],
    direction: 'inbound',
    important: true,
    snippet: 'Can you review the numbers before Monday?',
    ...overrides,
  }
}

export function eventItem(overrides: Partial<ConnectorItem> = {}): ConnectorItem {
  return {
    connectorId: 'calendar-main',
    source: 'calendar',
    externalId: 'evt_1',
    receivedAt: BASE_TIME,
    title: 'Q3 planning review',
    startsAt: BASE_TIME + 45 * 60_000,
    endsAt: BASE_TIME + 75 * 60_000,
    attendees: ['ada@example.test', 'user@example.test'],
    cancelled: false,
    allDay: false,
    free: false,
    ...overrides,
  }
}

export function minutesFromBase(minutes: number): number {
  return BASE_TIME + minutes * 60_000
}

export function hoursBeforeBase(hours: number): number {
  return BASE_TIME - hours * HOUR
}
