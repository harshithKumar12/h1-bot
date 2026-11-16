import { describe, expect, test } from 'bun:test'
import { toContractError } from '../src/error-mapping.js'
import { RunEventMapper } from '../src/event-mapper.js'
import { createModelRetryPlugin } from '../src/model-retry-plugin.js'
import type { VendorEvent } from '../src/types.js'
import { completionEvents } from './fixtures.js'

const end = (finish: unknown, id = 'final'): VendorEvent => ({
  type: 'session.step.ended', data: { assistantMessageID: id, finish },
})

describe('model endpoint error mapping', () => {
  for (const status of [401, 403, 402]) {
    test(`${status} is fatal-needs-user without endpoint or key values`, () => {
      const error = toContractError({
        type: 'api',
        status,
        message: 'rejected sk-model-error-test-key at https://private-endpoint.example/v1',
      })
      expect(error.kind).toBe('fatal')
      expect(error.code).toBe('model_endpoint_rejected')
      expect(error.message).toBe('Model endpoint rejected the request')
      expect(error.details).toEqual({ status, needsUser: true })
    })
  }

  for (const status of [429, 500, 501, 502, 503, 504, 599]) {
    test(`${status} is retryable`, () => {
      const error = toContractError({ type: 'provider.internal', status, retryAfterMs: 1500, message: 'secret endpoint body' })
      expect(error.kind).toBe('retryable')
      expect(error.details).toMatchObject({ status, retryAfterMs: 1500 })
      expect(error.message).not.toContain('secret endpoint body')
    })
  }

  for (const type of ['timeout', 'provider.timeout', 'provider.transport', 'provider.internal', 'provider.invalid-output']) {
    test(`${type} is retryable with a safe reason`, () => {
      const error = toContractError({ type, message: 'sk-model-error-test-key at https://private-endpoint.example/v1' })
      expect(error.kind).toBe('retryable')
      expect(error.message).not.toContain('sk-model-error-test-key')
      expect(error.message).not.toContain('https://')
      if (type.includes('timeout')) expect(error.message).toBe('Model endpoint timed out')
    })
  }

  test('a genuine tool permission denial remains needs_approval, not endpoint rejection', () => {
    const error = toContractError({ type: 'permission', status: 403, message: 'Tool approval required' })
    expect(error.kind).toBe('needs_approval')
    expect(error.code).toBe('harness_permission')
    expect(error.message).toBe('Tool approval required')
  })

  test('invalid retry hints cannot bypass backoff', () => {
    for (const retryAfterMs of [-1, NaN, Infinity, '1500']) {
      const error = toContractError({ type: 'api', status: 429, retryAfterMs })
      expect(error.details).toEqual({ status: 429 })
    }
  })
})

describe('terminal model completion evidence', () => {
  const success: VendorEvent = { type: 'session.execution.succeeded', data: {} }
  const text: VendorEvent = { type: 'session.text.ended', data: { assistantMessageID: 'final', text: 'Done' } }

  const invalid: Record<string, VendorEvent[]> = {
    'bare success signal': [],
    'text without a finished step': [text],
    'stop without text': [end('stop')],
    'whitespace text': [{ ...text, data: { assistantMessageID: 'final', text: ' \n ' } }, end('stop')],
    'malformed text': [{ ...text, data: { assistantMessageID: 'final', text: 42 } }, end('stop')],
    'missing finish': [text, end(undefined)],
    'malformed finish': [text, end({ reason: 'stop' })],
    'length-limited output': [text, end('length')],
    'tool calls without a final answer': [text, end('tool-calls')],
    'filtered output': [text, end('content-filter')],
    'text from a different step': [text, end('stop', 'other')],
    'earlier stop followed by an unfinished step': [text, end('stop'), { type: 'session.step.started', data: {} }],
  }
  for (const [name, events] of Object.entries(invalid)) {
    test(`${name} cannot become Done`, () => {
      const mapper = new RunEventMapper({ taskId: 'task', botId: 'bot' })
      for (const event of events) mapper.map(event)
      const result = mapper.map(success)
      expect(result.terminal).toBe('failed')
      expect(result.failure?.kind).toBe('retryable')
      expect(result.failure?.code).toBe('model_endpoint_invalid_response')
      expect(result.draft?.type).toBe('error')
    })
  }

  test('matching final text and a stop completion may succeed', () => {
    const mapper = new RunEventMapper({ taskId: 'task', botId: 'bot' })
    const results = completionEvents().map((event) => mapper.map(event))
    expect(results.at(-1)?.terminal).toBe('succeeded')
    expect(results.at(-1)?.failure).toBeUndefined()
  })

  test('step failure is terminal and retains the endpoint rejection even if success follows', () => {
    const mapper = new RunEventMapper({ taskId: 'task', botId: 'bot' })
    const result = mapper.map({
      type: 'session.step.failed',
      data: { error: { type: 'provider.auth', status: 401, message: 'private endpoint/key' } },
    })
    expect(result.terminal).toBe('failed')
    expect(result.failure?.code).toBe('model_endpoint_rejected')
    expect(result.draft?.payload).toMatchObject({ message: 'Model endpoint rejected the request', needsUser: true })
  })

  test('retry events do not expose the provider response body or endpoint', () => {
    const mapper = new RunEventMapper({ taskId: 'task', botId: 'bot' })
    const result = mapper.map({
      type: 'session.retry.scheduled', created: 1000,
      data: { attempt: 1, at: 1500, error: { type: 'provider.internal', status: 429, message: 'private endpoint/key' } },
    })
    expect(result.draft?.payload).toMatchObject({ attempt: 1, delay: 500, error: { status: 429, class: 'retryable' } })
    expect(JSON.stringify(result.draft)).not.toContain('private endpoint/key')
  })
})

test('the embedded core delegates retries to the durable runtime instead of multiplying its budget', async () => {
  let decide: ((event: { decision: { retry: boolean; delay?: number } }) => void) | undefined
  await createModelRetryPlugin().setup({
    session: { hook: async (name, callback) => {
      expect(name).toBe('retry')
      decide = callback
      return { dispose: async () => {} }
    } },
  })
  const event = { decision: { retry: true, delay: 2000 } }
  expect(decide).toBeDefined()
  decide?.(event)
  expect(event.decision).toEqual({ retry: false })
})
