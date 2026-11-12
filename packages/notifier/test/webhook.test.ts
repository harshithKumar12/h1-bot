import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { WEBHOOK_SIGNATURE_HEADER, WebhookChannel } from '../src/index.js'
import { sampleMessage } from './helpers.js'

const URL_UNDER_TEST = 'https://relay.example.test/hooks/approvals'
const SECRET = 'whsec_test_0123456789abcdef0123456789'
const OTHER_SECRET = 'whsec_test_fedcba9876543210fedcba9876543210'

interface Captured {
  url: string
  method: string
  body: string
  headers: Record<string, string>
}

function capturingFetch(status = 200, ok = true): { fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; ok: boolean }>; captured: Captured[] } {
  const captured: Captured[] = []
  return {
    captured,
    fetch: async (url, init) => {
      captured.push({ url, method: init.method, body: init.body, headers: init.headers })
      return { status, ok }
    },
  }
}

function hmac(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex')
}

describe('WebhookChannel signature', () => {
  test('signs the exact body and verifies only with the right key', async () => {
    const { fetch, captured } = capturingFetch()
    const channel = new WebhookChannel({ url: URL_UNDER_TEST, secret: SECRET, fetch, now: () => 42 })

    const delivery = await channel.send(sampleMessage({ id: 'ntf_wh_1' }))

    expect(delivery.ok).toBe(true)
    expect(delivery.channel).toBe('webhook')
    expect(captured).toHaveLength(1)

    const request = captured[0]
    expect(request?.url).toBe(URL_UNDER_TEST)
    expect(request?.method).toBe('POST')
    expect(request?.headers['content-type']).toBe('application/json')

    const signature = request?.headers[WEBHOOK_SIGNATURE_HEADER] ?? ''
    const body = request?.body ?? ''
    expect(signature).toBe(hmac(SECRET, body))
    expect(signature).not.toBe(hmac(OTHER_SECRET, body))
    expect(JSON.parse(body)).toMatchObject({ id: 'ntf_wh_1', requestId: 'apr_1' })
  })

  test('a different message body produces a different signature', async () => {
    const first = capturingFetch()
    const second = capturingFetch()
    await new WebhookChannel({ url: URL_UNDER_TEST, secret: SECRET, fetch: first.fetch }).send(
      sampleMessage({ id: 'ntf_wh_2', body: 'one' }),
    )
    await new WebhookChannel({ url: URL_UNDER_TEST, secret: SECRET, fetch: second.fetch }).send(
      sampleMessage({ id: 'ntf_wh_2', body: 'two' }),
    )
    expect(first.captured[0]?.headers[WEBHOOK_SIGNATURE_HEADER]).not.toBe(
      second.captured[0]?.headers[WEBHOOK_SIGNATURE_HEADER],
    )
  })
})

describe('WebhookChannel failures', () => {
  test('non-2xx is a failed delivery, not a throw', async () => {
    const { fetch } = capturingFetch(500, false)
    const channel = new WebhookChannel({ url: URL_UNDER_TEST, secret: SECRET, fetch })

    const delivery = await channel.send(sampleMessage({ id: 'ntf_wh_3' }))
    expect(delivery.ok).toBe(false)
    expect(delivery.error).toBe('webhook_http_500')
  })

  test('a transport error is reported without the body or secret', async () => {
    const channel = new WebhookChannel({
      url: URL_UNDER_TEST,
      secret: SECRET,
      fetch: async () => {
        throw new TypeError(`connect ECONNREFUSED ${URL_UNDER_TEST}?secret=${SECRET}`)
      },
    })

    const delivery = await channel.send(sampleMessage({ id: 'ntf_wh_4' }))
    expect(delivery.ok).toBe(false)
    expect(delivery.error).toBe('webhook_failed:TypeError')
    expect(delivery.error).not.toContain(SECRET)
    expect(delivery.error).not.toContain('ECONNREFUSED')
  })

  test('a timeout is a failed delivery and does not hang the caller', async () => {
    const channel = new WebhookChannel({
      url: URL_UNDER_TEST,
      secret: SECRET,
      timeoutMs: 25,
      fetch: () => new Promise(() => {}),
    })

    const delivery = await channel.send(sampleMessage({ id: 'ntf_wh_5' }))
    expect(delivery.ok).toBe(false)
    expect(delivery.error).toBe('webhook_timeout')
  })

  test('rejects an invalid configuration early', () => {
    expect(() => new WebhookChannel({ url: 'ftp://example.test', secret: SECRET })).toThrow()
    expect(() => new WebhookChannel({ url: URL_UNDER_TEST, secret: '' })).toThrow()
    expect(() => new WebhookChannel({ url: URL_UNDER_TEST, secret: SECRET, timeoutMs: 0 })).toThrow()
  })
})
