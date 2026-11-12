import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  DesktopChannel,
  EmailChannel,
  InboxChannel,
  InMemoryDeliveryStore,
  InMemoryInboxStore,
  NotificationService,
  WebhookChannel,
  signWebhookBody,
} from '../src/index.js'
import type { EmailMessage, FetchLike } from '../src/index.js'
import { sampleMessage } from './helpers.js'

const SECRET = 'whsec_test_0123456789abcdef0123456789'

interface Harness {
  readonly service: NotificationService
  readonly toasts: number[]
  readonly emails: EmailMessage[]
  readonly store: InMemoryInboxStore
  readonly bodies: string[]
  readonly signatures: string[]
}

function harness(): Harness {
  const toasts: number[] = []
  const emails: EmailMessage[] = []
  const store = new InMemoryInboxStore()
  const bodies: string[] = []
  const signatures: string[] = []

  const fakeFetch: FetchLike = async (_url, init) => {
    bodies.push(init.body)
    signatures.push(init.headers['x-h1bot-signature'] ?? '')
    return { status: 200, ok: true }
  }

  const service = new NotificationService({
    channels: [
      new DesktopChannel({ toast: () => void toasts.push(1) }),
      new InboxChannel({ store }),
      new WebhookChannel({ url: 'https://relay.example.test/hook', secret: SECRET, fetch: fakeFetch }),
      new EmailChannel({ to: 'owner@example.test', transport: { send: (mail) => void emails.push(mail) } }),
    ],
  })

  return { service, toasts, emails, store, bodies, signatures }
}

describe('NotificationService fan-out', () => {
  test('delivers one message to desktop, inbox, webhook and email', async () => {
    const testHarness = harness()
    const message = sampleMessage({ id: 'ntf_1' })

    const deliveries = await testHarness.service.send(message)

    expect(deliveries.map((item) => item.channel)).toEqual(['desktop', 'inbox', 'webhook', 'email'])
    expect(deliveries.every((item) => item.ok)).toBe(true)
    expect(deliveries.every((item) => item.messageId === 'ntf_1')).toBe(true)
    expect(testHarness.toasts).toHaveLength(1)
    expect(testHarness.emails).toHaveLength(1)
    expect(testHarness.bodies).toHaveLength(1)
    expect(testHarness.signatures).toHaveLength(1)

    const inbox = await testHarness.store.list()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.status).toBe('pending')

    const email = testHarness.emails[0]
    expect(email?.to).toBe('owner@example.test')
    expect(email?.text).toContain('Approve: http://127.0.0.1:9999/decision?action=approve')
    expect(email?.text).toContain('Tool: email.send')

    const body = testHarness.bodies[0] ?? ''
    const expected = createHmac('sha256', SECRET).update(body, 'utf8').digest('hex')
    expect(testHarness.signatures[0]).toBe(expected)
    expect(signWebhookBody(SECRET, body)).toBe(expected)
    expect(JSON.parse(body)).toMatchObject({ id: 'ntf_1', kind: 'approval.request' })
  })

  test('a channel failure is reported and does not stop the others', async () => {
    const store = new InMemoryInboxStore()
    const deliveries: string[] = []
    const service = new NotificationService({
      channels: [
        new DesktopChannel({
          toast: () => {
            throw new Error('no display server')
          },
        }),
        new InboxChannel({ store }),
        new EmailChannel({
          to: 'owner@example.test',
          transport: { send: () => void deliveries.push('email') },
        }),
      ],
    })

    const result = await service.send(sampleMessage({ id: 'ntf_2' }))

    expect(result.map((item) => item.ok)).toEqual([false, true, true])
    expect(result[0]?.error).toStartWith('desktop_failed:')
    expect(result[0]?.error).not.toContain('display server')
    expect(deliveries).toEqual(['email'])
    expect(await store.list()).toHaveLength(1)
  })

  test('a requested channel that is not configured is a failed delivery, not a throw', async () => {
    const service = new NotificationService({ channels: [new InboxChannel({ store: new InMemoryInboxStore() })] })
    const result = await service.send(sampleMessage({ id: 'ntf_3' }), ['inbox', 'webhook'])
    expect(result).toHaveLength(2)
    expect(result[1]?.error).toBe('channel_not_configured')
  })
})

describe('NotificationService dedupe', () => {
  test('a dedupe key is delivered once', async () => {
    const testHarness = harness()
    const message = sampleMessage({ id: 'ntf_4', dedupeKey: 'approval:apr_1:request' })

    const first = await testHarness.service.send(message)
    const second = await testHarness.service.send(message)

    expect(first).toHaveLength(4)
    expect(second).toEqual([])
    expect(testHarness.toasts).toHaveLength(1)
    expect(testHarness.emails).toHaveLength(1)
    expect(await testHarness.service.list()).toHaveLength(4)
  })

  test('dedupe uses the message id when no key is given', async () => {
    const testHarness = harness()
    const message = sampleMessage({ id: 'ntf_5' })

    await testHarness.service.send(message)
    const second = await testHarness.service.send(message)

    expect(second).toEqual([])
    expect(testHarness.toasts).toHaveLength(1)
  })

  test('dedupe is persisted in the injected store, so a new service honours it', async () => {
    const store = new InMemoryDeliveryStore()
    const first = new NotificationService({ channels: [new InboxChannel({ store: new InMemoryInboxStore() })], store })
    const second = new NotificationService({ channels: [new InboxChannel({ store: new InMemoryInboxStore() })], store })

    await first.send(sampleMessage({ id: 'ntf_6', dedupeKey: 'stable' }))
    expect(await second.send(sampleMessage({ id: 'ntf_6', dedupeKey: 'stable' }))).toEqual([])
  })

  test('a key is released when nothing was delivered, so a retry can succeed', async () => {
    let attempts = 0
    const service = new NotificationService({
      channels: [
        new DesktopChannel({
          toast: () => {
            attempts += 1
            throw new Error('still no display')
          },
        }),
      ],
    })
    const message = sampleMessage({ id: 'ntf_7', dedupeKey: 'retry-me' })

    expect((await service.send(message)).every((item) => !item.ok)).toBe(true)
    expect((await service.send(message)).every((item) => !item.ok)).toBe(true)
    expect(attempts).toBe(2)
  })
})

describe('NotificationService history', () => {
  test('list filters by task and request, newest last', async () => {
    const service = new NotificationService({ channels: [new InboxChannel({ store: new InMemoryInboxStore() })] })
    await service.send(sampleMessage({ id: 'a', taskId: 'task_1', requestId: 'apr_1', createdAt: 1 }))
    await service.send(sampleMessage({ id: 'b', taskId: 'task_1', requestId: 'apr_2', createdAt: 2 }))
    await service.send(sampleMessage({ id: 'c', taskId: 'task_2', requestId: 'apr_3', createdAt: 3 }))

    expect((await service.list({ taskId: 'task_1' })).map((item) => item.messageId)).toEqual(['a', 'b'])
    expect((await service.list({ requestId: 'apr_2' })).map((item) => item.messageId)).toEqual(['b'])
    expect((await service.list()).map((item) => item.messageId)).toEqual(['a', 'b', 'c'])
  })

  test('an override with a single channel sends only that channel', async () => {
    const testHarness = harness()
    const result = await testHarness.service.send(sampleMessage({ id: 'ntf_8' }), ['inbox'])
    expect(result.map((item) => item.channel)).toEqual(['inbox'])
    expect(testHarness.toasts).toHaveLength(0)
    expect(testHarness.emails).toHaveLength(0)
  })
})
