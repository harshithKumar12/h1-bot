import { describe, expect, test } from 'bun:test'
import type { EventEnvelope } from '@h1bot/contracts'
import {
  REDACTION_PLACEHOLDER,
  Redactor,
  createRedactedLogger,
  redactEventEnvelope,
} from '../src/redaction/redactor.js'

const SAMPLES = {
  openai: 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
  anthropic: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
  github: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  fineGrained: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789',
  aws: 'AKIAIOSFODNN7EXAMPLE',
  google: 'AIzaSyA1234567890abcdefghijklmnopqrstuv',
  slack: 'xoxb-123456789012-abcdefghijklmnop',
  stripe: 'sk_live_51H8abcdefghijklmnopqrstuv',
  nvidia: 'nvapi-abcdefghijklmnopqrstuvwxyz0123456789',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  launch: 'h1b_abcdefghijklmnopqrstuvwxyz0123456789',
} as const

describe('redactor patterns', () => {
  test('removes well-known credential shapes', () => {
    const redactor = new Redactor()
    for (const [name, value] of Object.entries(SAMPLES)) {
      const output = redactor.redactText(`before ${value} after`)
      expect(output).not.toContain(value)
      expect(output).toContain('before')
      expect(output).toContain('after')
      void name
    }
  })

  test('removes a PEM private key block', () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'
    expect(new Redactor().redactText(`key: ${key}`)).not.toContain('AAAA')
  })

  test('removes bearer tokens and secret JSON fields', () => {
    const redactor = new Redactor()
    expect(redactor.redactText('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop')
    const json = JSON.stringify({ apiKey: 'super-secret-value', name: 'bot' })
    const output = redactor.redactText(json)
    expect(output).not.toContain('super-secret-value')
    expect(output).toContain('bot')
  })

  test('removes URL credentials and query tokens', () => {
    const redactor = new Redactor()
    const output = redactor.redactUrl('https://user:pass@example.com/api?api_key=abc123&x=1')
    expect(output).not.toContain('pass')
    expect(output).not.toContain('abc123')
    expect(new Redactor().redactText('https://site/?token=abc123456')).not.toContain('abc123456')
  })

  test('leaves ordinary text alone', () => {
    const text = 'The quick brown fox jumps over the lazy dog at 10:07.'
    expect(new Redactor().redactText(text)).toBe(text)
  })

  test('truncates enormous inputs', () => {
    const huge = 'a'.repeat(1_200_000)
    const output = new Redactor().redactText(huge)
    expect(output.length).toBeLessThan(huge.length)
    expect(output.endsWith('[truncated]')).toBe(true)
  })
})

describe('registered secrets', () => {
  test('removes an exact registered value everywhere', () => {
    const redactor = new Redactor()
    redactor.registerSecret('model.deepseek.apiKey', 'plain-value-12345')
    expect(redactor.registeredCount).toBe(1)
    const output = redactor.redactText('the key is plain-value-12345, repeat plain-value-12345')
    expect(output).not.toContain('plain-value-12345')
    expect(output.split(REDACTION_PLACEHOLDER).length).toBe(3)
  })

  test('does not register values that are too short', () => {
    const redactor = new Redactor({ minRegisteredLength: 8 })
    redactor.registerSecret('x', 'short')
    expect(redactor.registeredCount).toBe(0)
    expect(new Redactor({ minRegisteredLength: 8 }).redactText('short')).toBe('short')
  })

  test('ignores non-strings and the placeholder itself', () => {
    const redactor = new Redactor()
    redactor.registerSecret('a', 123)
    redactor.registerSecret('b', REDACTION_PLACEHOLDER)
    expect(redactor.registeredCount).toBe(0)
  })

  test('caps the number of remembered values', () => {
    const redactor = new Redactor({ minRegisteredLength: 1 })
    for (let i = 0; i < 300; i += 1) redactor.registerSecret('k', `value-${i}-xxxxxxxx`)
    expect(redactor.registeredCount).toBeLessThanOrEqual(256)
  })
})

describe('structured redaction', () => {
  test('redacts sensitive object keys but keeps structure', () => {
    const redactor = new Redactor()
    const output = redactor.redact({
      name: 'bot',
      apiKey: 'abc',
      nested: { password: 'hunter2', note: 'Bearer abcdefghijklmnop' },
      list: ['sk-ant-abcdefghijklmnopqrstuvwxyz01'],
    }) as Record<string, unknown>
    expect(output.name).toBe('bot')
    expect(output.apiKey).toBe(REDACTION_PLACEHOLDER)
    expect((output.nested as Record<string, unknown>).password).toBe(REDACTION_PLACEHOLDER)
    expect((output.nested as Record<string, unknown>).note).not.toContain('abcdefghijklmnop')
    expect((output.list as string[])[0]).not.toContain('sk-ant')
  })

  test('is non-mutating', () => {
    const redactor = new Redactor()
    const input = { apiKey: 'abc', nested: { token: 'xyz' } }
    redactor.redact(input)
    expect(input.apiKey).toBe('abc')
    expect(input.nested.token).toBe('xyz')
  })

  test('survives cycles and deep nesting', () => {
    const redactor = new Redactor()
    const cyclic: Record<string, unknown> = { name: 'x' }
    cyclic.self = cyclic
    expect(() => redactor.redact(cyclic)).not.toThrow()
    let deep: Record<string, unknown> = {}
    const head = deep
    for (let i = 0; i < 20; i += 1) {
      const next: Record<string, unknown> = {}
      deep.child = next
      deep = next
    }
    expect(() => redactor.redact(head)).not.toThrow()
  })

  test('handles errors without leaking values', () => {
    const redactor = new Redactor()
    const error = new Error('failed with sk-ant-abcdefghijklmnopqrstuvwxyz01')
    const output = redactor.redactError(error)
    expect(String(output.message)).not.toContain('sk-ant-abcdefghijklmnopqrstuvwxyz01')
    expect(output.name).toBe('Error')
  })

  test('redacts headers', () => {
    const output = new Redactor().redactHeaders({
      authorization: 'Bearer abcdefghijklmnop',
      'set-cookie': 'session=abc',
      accept: 'application/json',
      'x-array': ['one', 'two'],
    })
    expect(output.authorization).toBe(REDACTION_PLACEHOLDER)
    expect(output['set-cookie']).toBe(REDACTION_PLACEHOLDER)
    expect(output.accept).toBe('application/json')
    expect(output['x-array']).toBe('one, two')
  })

  test('redactEventEnvelope only touches the payload', () => {
    const redactor = new Redactor()
    const envelope: EventEnvelope<{ apiKey: string; text: string }> = {
      id: 'evt_1',
      taskId: 'task_1',
      botId: 'bot_1',
      seq: 1,
      type: 'agent.message',
      ts: 1,
      payload: { apiKey: 'secret-value-123', text: 'hello' },
    }
    const redacted = redactEventEnvelope(envelope, redactor) as EventEnvelope<Record<string, unknown>>
    expect(redacted.id).toBe('evt_1')
    expect(redacted.payload.apiKey).toBe(REDACTION_PLACEHOLDER)
    expect(redacted.payload.text).toBe('hello')
    expect(JSON.stringify(redacted)).not.toContain('secret-value-123')
  })

  test('the redacted logger scrubs messages and data', () => {
    const lines: Array<{ level: string; message: string; data?: unknown }> = []
    const logger = createRedactedLogger(new Redactor(), (level, message, data) => {
      lines.push({ level, message, data })
    })
    logger.error('failed with sk-ant-abcdefghijklmnopqrstuvwxyz01', { apiKey: 'abc', ok: true })
    expect(lines).toHaveLength(1)
    expect(lines[0]?.message).not.toContain('sk-ant')
    expect((lines[0]?.data as Record<string, unknown> | undefined)?.apiKey).toBe(
      REDACTION_PLACEHOLDER,
    )
    expect(() =>
      createRedactedLogger(new Redactor(), () => {
        throw new Error('sink down')
      }).info('still safe'),
    ).not.toThrow()
  })
})
