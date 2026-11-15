import { describe, expect, test } from 'bun:test'
import { CdpConnection, type CdpEvent, type CdpTransport } from '../../src/browser/cdp.js'
import { BrowserError } from '../../src/browser/errors.js'

/** A transport that records sends and lets the test answer them. */
function fakeTransport(): {
  readonly transport: CdpTransport
  readonly sent: Array<Record<string, unknown>>
  readonly emit: (message: unknown) => void
  readonly closeFromBrowser: (reason?: string) => void
  readonly closed: () => boolean
} {
  const sent: Array<Record<string, unknown>> = []
  const handlers: {
    message?: (message: string) => void
    close?: (reason: string) => void
  } = {}
  let closed = false
  return {
    transport: {
      send(message) {
        sent.push(JSON.parse(message) as Record<string, unknown>)
      },
      close() {
        closed = true
      },
      onMessage(handler) {
        handlers.message = handler
      },
      onClose(handler) {
        handlers.close = handler
      },
    },
    sent,
    emit(message) {
      handlers.message?.(JSON.stringify(message))
    },
    closeFromBrowser(reason = 'socket closed') {
      handlers.close?.(reason)
    },
    closed: () => closed,
  }
}

async function connect(): Promise<{ readonly connection: CdpConnection; readonly fake: ReturnType<typeof fakeTransport> }> {
  const fake = fakeTransport()
  const connection = await CdpConnection.connect('ws://127.0.0.1:1/devtools/browser/x', {
    transport: async () => fake.transport,
  })
  return { connection, fake }
}

describe('CdpConnection', () => {
  test('correlates responses by id', async () => {
    const { connection, fake } = await connect()
    const answer = connection.send<{ value: number }>('Runtime.evaluate', { expression: '1' }, 'session_1')
    expect(fake.sent[0]).toEqual({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression: '1' },
      sessionId: 'session_1',
    })
    fake.emit({ id: 1, result: { value: 41 } })
    await expect(answer).resolves.toEqual({ value: 41 })
    connection.close()
  })

  test('turns a protocol error into a BrowserError with the method name', async () => {
    const { connection, fake } = await connect()
    const answer = connection.send('Target.createTarget')
    fake.emit({ id: 1, error: { code: -32601, message: 'Method not found' } })
    await expect(answer).rejects.toBeInstanceOf(BrowserError)
    await expect(answer).rejects.toMatchObject({ code: 'browser_cdp_error' })
    connection.close()
  })

  test('delivers events and scopes waitForEvent to one session', async () => {
    const { connection, fake } = await connect()
    const events: CdpEvent[] = []
    const off = connection.on((event) => events.push(event))
    fake.emit({ method: 'Page.loadEventFired', params: {}, sessionId: 'page_a' })
    expect(events).toHaveLength(1)
    expect(events[0]?.sessionId).toBe('page_a')

    const waiting = connection.waitForEvent('Page.loadEventFired', { sessionId: 'page_b' })
    fake.emit({ method: 'Page.loadEventFired', params: {}, sessionId: 'page_a' })
    fake.emit({ method: 'Page.loadEventFired', params: {}, sessionId: 'page_b' })
    await expect(waiting).resolves.toMatchObject({ sessionId: 'page_b' })
    off()
    connection.close()
  })

  test('a closed transport rejects every pending call', async () => {
    const { connection, fake } = await connect()
    const answer = connection.send('Page.navigate')
    fake.closeFromBrowser('browser gone')
    await expect(answer).rejects.toMatchObject({ code: 'browser_cdp_error' })
    expect(connection.isClosed).toBe(true)
    await expect(connection.send('Page.navigate')).rejects.toMatchObject({ code: 'browser_cdp_error' })
  })

  test('a caller-supplied transport failure is reported as a launch failure', async () => {
    await expect(
      CdpConnection.connect('ws://127.0.0.1:1/x', {
        transport: async () => {
          throw new Error('refused')
        },
      }),
    ).rejects.toMatchObject({ code: 'browser_launch_failed' })
  })
})
