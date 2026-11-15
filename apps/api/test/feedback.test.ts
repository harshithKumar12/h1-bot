import { describe, expect, test } from 'bun:test'
import { csvCell, escapeHtml, parseFeedbackInput, parseWaitlistInput } from '../src/feedback/input.js'
import { bodyOf, call, createHarness, errorCode, type Harness } from './support/harness.js'

const ADMIN_TOKEN = 'test-admin-token'
const ENABLED = { feedback: { enabled: true, adminToken: ADMIN_TOKEN } } as const

function enabledHarness(overrides: Parameters<typeof createHarness>[0] = {}): Harness {
  return createHarness({
    ...overrides,
    config: { ...overrides.config, feedback: { enabled: true, adminToken: ADMIN_TOKEN } },
  })
}

/** CSV responses are text, so they bypass the JSON helper in `call`. */
async function raw(
  harness: Harness,
  method: string,
  path: string,
  options: { token?: string } = {},
): Promise<{ status: number; text: string; headers: Headers }> {
  const headers = new Headers()
  if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`)
  const response = await harness.api.handle(new Request(`http://api.test${path}`, { method, headers }))
  return { status: response.status, text: await response.text(), headers: response.headers }
}

const FEEDBACK = { category: 'idea', message: 'Add a dark mode.' }

describe('feedback feature flag', () => {
  test('the routes do not exist until the flag is on', async () => {
    const harness = createHarness()

    for (const [method, path] of [
      ['POST', '/feedback'],
      ['POST', '/waitlist'],
      ['POST', '/waitlist/remove'],
      ['GET', '/admin/feedback.csv'],
      ['GET', '/admin/waitlist.csv'],
    ] as const) {
      const result = await call(harness, method, path, { body: FEEDBACK })
      expect(result.status).toBe(404)
      expect(errorCode(result)).toBe('not_found')
    }
  })

  test('the flag is off by default in a fresh config', async () => {
    const harness = createHarness()
    expect(harness.config.feedback.enabled).toBe(false)
    expect(harness.config.feedback.adminToken).toBeNull()
  })
})

describe('POST /feedback', () => {
  test('accepts a valid message and stores it', async () => {
    const harness = enabledHarness()
    const result = await call(harness, 'POST', '/feedback', {
      body: { ...FEEDBACK, email: 'Someone@Example.com ', appVersion: '1.2.3' },
    })

    expect(result.status).toBe(201)
    expect(bodyOf<{ status: string }>(result)).toEqual({ status: 'received' })

    const [record] = await harness.feedbackStore.listFeedback()
    expect(record).toMatchObject({
      category: 'idea',
      message: 'Add a dark mode.',
      email: 'someone@example.com',
      appVersion: '1.2.3',
      createdAt: harness.clock.now(),
    })
  })

  test('email and appVersion are optional', async () => {
    const harness = enabledHarness()
    const result = await call(harness, 'POST', '/feedback', { body: FEEDBACK })
    expect(result.status).toBe(201)

    const [record] = await harness.feedbackStore.listFeedback()
    expect(record?.email).toBeNull()
    expect(record?.appVersion).toBeNull()
  })

  test('rejects an unknown category, an empty message and an oversized message', async () => {
    const harness = enabledHarness()

    const badCategory = await call(harness, 'POST', '/feedback', {
      body: { category: 'complaint', message: 'hi' },
    })
    expect(badCategory.status).toBe(400)
    expect(errorCode(badCategory)).toBe('invalid_category')

    const empty = await call(harness, 'POST', '/feedback', { body: { category: 'bug', message: '   ' } })
    expect(empty.status).toBe(400)
    expect(errorCode(empty)).toBe('invalid_message')

    const tooLong = await call(harness, 'POST', '/feedback', {
      body: { category: 'bug', message: 'x'.repeat(4001) },
    })
    expect(tooLong.status).toBe(400)
    expect(errorCode(tooLong)).toBe('invalid_message')

    expect(await harness.feedbackStore.listFeedback()).toHaveLength(0)
  })

  test('rejects a malformed email and a non-object body', async () => {
    const harness = enabledHarness()

    const badEmail = await call(harness, 'POST', '/feedback', { body: { ...FEEDBACK, email: 'not-an-email' } })
    expect(badEmail.status).toBe(400)
    expect(errorCode(badEmail)).toBe('invalid_email')

    const array = await call(harness, 'POST', '/feedback', { body: [] })
    expect(array.status).toBe(400)
    expect(errorCode(array)).toBe('invalid_body')
  })

  test('strips control characters but keeps newlines', async () => {
    const harness = enabledHarness()
    await call(harness, 'POST', '/feedback', {
      body: { category: 'bug', message: 'line one\u0000\r\nline two' },
    })

    const [record] = await harness.feedbackStore.listFeedback()
    expect(record?.message).toBe('line one\nline two')
  })
})

describe('POST /waitlist', () => {
  test('joins once and reports the duplicate without writing twice', async () => {
    const harness = enabledHarness()

    const first = await call(harness, 'POST', '/waitlist', { body: { email: 'a@example.com', note: 'mac' } })
    expect(first.status).toBe(201)
    expect(bodyOf<{ status: string }>(first)).toEqual({ status: 'joined' })

    const again = await call(harness, 'POST', '/waitlist', { body: { email: '  A@Example.COM ' } })
    expect(again.status).toBe(200)
    expect(bodyOf<{ status: string }>(again)).toEqual({ status: 'already_joined' })

    const stored = await harness.feedbackStore.listWaitlist()
    expect(stored).toHaveLength(1)
    expect(stored[0]?.email).toBe('a@example.com')
    expect(stored[0]?.note).toBe('mac')
  })

  test('requires a valid email and caps the note', async () => {
    const harness = enabledHarness()

    const missing = await call(harness, 'POST', '/waitlist', { body: {} })
    expect(missing.status).toBe(400)
    expect(errorCode(missing)).toBe('invalid_email')

    const badNote = await call(harness, 'POST', '/waitlist', {
      body: { email: 'a@example.com', note: 'x'.repeat(1001) },
    })
    expect(badNote.status).toBe(400)
    expect(errorCode(badNote)).toBe('invalid_note')
  })

  test('a filled honeypot looks successful but writes nothing', async () => {
    const harness = enabledHarness()

    const feedback = await call(harness, 'POST', '/feedback', { body: { ...FEEDBACK, website: 'spam.example' } })
    expect(feedback.status).toBe(201)
    expect(bodyOf<{ status: string }>(feedback)).toEqual({ status: 'received' })

    const waitlist = await call(harness, 'POST', '/waitlist', {
      body: { email: 'bot@example.com', website: 'spam.example' },
    })
    expect(waitlist.status).toBe(201)

    expect(await harness.feedbackStore.listFeedback()).toHaveLength(0)
    expect(await harness.feedbackStore.listWaitlist()).toHaveLength(0)
  })
})

describe('POST /waitlist/remove', () => {
  test('removes a listed address and never reveals membership', async () => {
    const harness = enabledHarness()
    await call(harness, 'POST', '/waitlist', { body: { email: 'a@example.com' } })

    const removed = await call(harness, 'POST', '/waitlist/remove', { body: { email: 'A@example.com' } })
    expect(removed.status).toBe(200)
    expect(bodyOf<{ status: string }>(removed)).toEqual({ status: 'ok' })
    expect(await harness.feedbackStore.listWaitlist()).toHaveLength(0)

    const unknown = await call(harness, 'POST', '/waitlist/remove', { body: { email: 'nobody@example.com' } })
    expect(unknown.status).toBe(200)
    expect(bodyOf<{ status: string }>(unknown)).toEqual({ status: 'ok' })
    expect(unknown.body).toEqual(removed.body)
  })
})

describe('rate limits', () => {
  test('sixth submission from one address is 429, other addresses are unaffected', async () => {
    let ip = '198.51.100.1'
    const harness = enabledHarness({ clientIp: () => ip })

    for (let index = 0; index < 5; index += 1) {
      const result = await call(harness, 'POST', '/feedback', { body: FEEDBACK })
      expect(result.status).toBe(201)
    }

    const limited = await call(harness, 'POST', '/feedback', { body: FEEDBACK })
    expect(limited.status).toBe(429)
    expect(errorCode(limited)).toBe('rate_limited')
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)

    ip = '198.51.100.2'
    expect((await call(harness, 'POST', '/feedback', { body: FEEDBACK })).status).toBe(201)
  })

  test('the waitlist and removal forms have their own counters', async () => {
    const harness = enabledHarness()

    for (let index = 0; index < 5; index += 1) {
      expect((await call(harness, 'POST', '/waitlist', { body: { email: `p${index}@example.com` } })).status).toBeLessThan(300)
    }
    expect((await call(harness, 'POST', '/waitlist', { body: { email: 'p6@example.com' } })).status).toBe(429)

    // The removal counter is separate, so it still answers.
    expect((await call(harness, 'POST', '/waitlist/remove', { body: { email: 'p0@example.com' } })).status).toBe(200)
  })

  test('the window resets after ten minutes', async () => {
    const harness = enabledHarness()
    for (let index = 0; index < 5; index += 1) {
      await call(harness, 'POST', '/feedback', { body: FEEDBACK })
    }
    expect((await call(harness, 'POST', '/feedback', { body: FEEDBACK })).status).toBe(429)

    harness.clock.advance(10 * 60 * 1000 + 1)
    expect((await call(harness, 'POST', '/feedback', { body: FEEDBACK })).status).toBe(201)
  })
})

describe('admin CSV export', () => {
  test('requires the bearer token', async () => {
    const harness = enabledHarness()
    await call(harness, 'POST', '/feedback', { body: FEEDBACK })

    for (const path of ['/admin/feedback.csv', '/admin/waitlist.csv']) {
      const none = await raw(harness, 'GET', path)
      expect(none.status).toBe(401)
      expect(JSON.parse(none.text)).toMatchObject({ code: 'unauthorized' })

      const wrong = await raw(harness, 'GET', path, { token: 'nope' })
      expect(wrong.status).toBe(401)
    }
  })

  test('is closed when no admin token is configured', async () => {
    const harness = createHarness({
      config: { feedback: { enabled: true, adminToken: null } },
    })
    const result = await raw(harness, 'GET', '/admin/feedback.csv', { token: ADMIN_TOKEN })
    expect(result.status).toBe(401)
  })

  test('returns RFC 4180 CSV with a BOM, header row and formula guard', async () => {
    const harness = enabledHarness()
    await call(harness, 'POST', '/feedback', {
      body: { category: 'other', message: '=cmd()"<b>hi</b>', email: 'a@example.com' },
    })
    await call(harness, 'POST', '/waitlist', { body: { email: 'b@example.com', note: '+1 555' } })

    const feedback = await raw(harness, 'GET', '/admin/feedback.csv', { token: ADMIN_TOKEN })
    expect(feedback.status).toBe(200)
    expect(feedback.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(feedback.headers.get('content-disposition')).toBe('attachment; filename="feedback.csv"')
    expect(feedback.headers.get('cache-control')).toBe('no-store')
    expect(feedback.text.startsWith('\uFEFF')).toBe(true)
    expect(feedback.text).toContain('"id","category","message","email","app_version","created_at"')
    expect(feedback.text).toContain(`"'=cmd()""<b>hi</b>"`)
    expect(feedback.text).toContain('"other"')

    const waitlist = await raw(harness, 'GET', '/admin/waitlist.csv', { token: ADMIN_TOKEN })
    expect(waitlist.text).toContain('"id","email","note","created_at"')
    expect(waitlist.text).toContain(`"'+1 555"`)
    expect(waitlist.text).toContain('"b@example.com"')
  })

  test('an empty table still returns the header row', async () => {
    const harness = enabledHarness()
    const result = await raw(harness, 'GET', '/admin/feedback.csv', { token: ADMIN_TOKEN })
    expect(result.status).toBe(200)
    expect(result.text).toBe('\uFEFF"id","category","message","email","app_version","created_at"\r\n')
  })
})

describe('input helpers', () => {
  test('csvCell always quotes, doubles quotes and neutralises formulas', () => {
    expect(csvCell('plain')).toBe('"plain"')
    expect(csvCell('a"b')).toBe('"a""b"')
    expect(csvCell(null)).toBe('""')
    expect(csvCell(42)).toBe('"42"')
    for (const dangerous of ['=1+1', '+1', '-1', '@SUM(A1)', '\tvalue', '\rvalue']) {
      expect(csvCell(dangerous)).toBe(`"'${dangerous}"`)
    }
  })

  test('escapeHtml encodes the five HTML-sensitive characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })

  test('parsers reject things the API cannot store', () => {
    expect(() => parseFeedbackInput(null)).toThrow()
    expect(() => parseWaitlistInput({ email: 'a@b' })).toThrow()
    expect(parseWaitlistInput({ email: 'A@B.CO' })).toEqual({ email: 'a@b.co', note: null })
  })
})
