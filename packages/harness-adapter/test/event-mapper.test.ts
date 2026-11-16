import { describe, expect, test } from 'bun:test'
import type { EventDraft } from '@h1bot/contracts'
import { RunEventMapper } from '../src/event-mapper.js'
import type { VendorEvent } from '../src/types.js'

const API_KEY = 'sk-test-secret-123456789'

function mapper(secrets: readonly string[] = []): RunEventMapper {
  return new RunEventMapper({ taskId: 'task_1', botId: 'bot_1' }, secrets)
}

function event(type: string, data: Record<string, unknown> = {}, created?: number): VendorEvent {
  return { type, ...(created === undefined ? {} : { created }), data }
}

function payloadOf(draft: EventDraft | null): Record<string, unknown> {
  if (!draft) throw new Error('expected a mapped draft')
  return draft.payload as Record<string, unknown>
}

describe('run event mapper (H4)', () => {
  test('maps step start and end with the vendor step id', () => {
    const map = mapper()
    const started = map.map(
      event(
        'session.step.started',
        {
          assistantMessageID: 'msg_1',
          agent: 'build',
          model: { providerID: 'openai-compatible', id: 'test-model' },
          started: 1_700_000_000_000,
        },
        1_700_000_000_001,
      ),
    )
    expect(started.draft?.type).toBe('step.start')
    expect(started.draft?.taskId).toBe('task_1')
    expect(started.draft?.botId).toBe('bot_1')
    expect(started.draft?.ts).toBe(1_700_000_000_001)
    expect(payloadOf(started.draft)).toEqual({
      stepId: 'msg_1',
      agent: 'build',
      model: { providerID: 'openai-compatible', id: 'test-model' },
      startedAt: 1_700_000_000_000,
    })

    const ended = map.map(
      event('session.step.ended', {
        assistantMessageID: 'msg_1',
        finish: 'stop',
        rawFinish: 'stop',
        tokens: { input: 10, output: 5 },
        cost: 0.001,
        files: [],
      }),
    )
    expect(ended.draft?.type).toBe('step.end')
    expect(payloadOf(ended.draft)).toEqual({
      stepId: 'msg_1',
      finish: 'stop',
      rawFinish: 'stop',
      tokens: { input: 10, output: 5 },
      cost: 0.001,
      files: [],
    })
  })

  test('maps text deltas and completion, redacting the key', () => {
    const map = mapper([API_KEY])
    const delta = map.map(event('session.text.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: `hi ${API_KEY}` }))
    expect(delta.draft?.type).toBe('agent.message')
    expect(payloadOf(delta.draft)).toEqual({
      kind: 'text',
      messageId: 'msg_1',
      ordinal: 0,
      delta: 'hi [redacted]',
    })

    const ended = map.map(event('session.text.ended', { assistantMessageID: 'msg_1', ordinal: 0, text: `done ${API_KEY}` }))
    expect(payloadOf(ended.draft)).toEqual({
      kind: 'text.completed',
      messageId: 'msg_1',
      ordinal: 0,
      text: 'done [redacted]',
      final: true,
    })
  })

  test('maps reasoning deltas and completion', () => {
    const map = mapper()
    const delta = map.map(event('session.reasoning.delta', { assistantMessageID: 'msg_1', ordinal: 1, delta: 'thinking' }))
    expect(payloadOf(delta.draft)).toEqual({
      kind: 'reasoning',
      messageId: 'msg_1',
      ordinal: 1,
      delta: 'thinking',
    })

    const ended = map.map(event('session.reasoning.ended', { assistantMessageID: 'msg_1', ordinal: 1, text: 'thought' }))
    expect(payloadOf(ended.draft)).toEqual({
      kind: 'reasoning.completed',
      messageId: 'msg_1',
      ordinal: 1,
      text: 'thought',
      final: true,
    })
  })

  test('learns tool names from tool.input.started and never emits that event', () => {
    const map = mapper()
    const started = map.map(event('session.tool.input.started', { id: 'call_1', name: 'read' }))
    expect(started.draft).toBeNull()
    expect(map.toolName('call_1')).toBe('read')

    const called = map.map(event('session.tool.called', { id: 'call_1', input: { path: 'notes.txt' }, executed: true }))
    expect(called.draft?.type).toBe('tool.call')
    expect(payloadOf(called.draft)).toEqual({
      callId: 'call_1',
      name: 'read',
      input: { path: 'notes.txt' },
      executed: true,
    })

    const success = map.map(
      event('session.tool.success', { id: 'call_1', content: [{ type: 'text', text: 'hello' }], metadata: { bytes: 6 } }),
    )
    expect(success.draft?.type).toBe('tool.result')
    expect(payloadOf(success.draft)).toEqual({
      callId: 'call_1',
      name: 'read',
      ok: true,
      content: [{ type: 'text', text: 'hello' }],
      metadata: { bytes: 6 },
    })
  })

  test('an unknown tool id is reported honestly as unknown', () => {
    const map = mapper()
    const called = map.map(event('session.tool.called', { id: 'call_x', input: {}, executed: false }))
    expect(payloadOf(called.draft).name).toBe('unknown')
  })

  test('maps tool failure with a classified, redacted error', () => {
    const map = mapper([API_KEY])
    map.map(event('session.tool.input.started', { id: 'call_2', name: 'shell' }))
    const failed = map.map(
      event('session.tool.failed', {
        id: 'call_2',
        content: [],
        error: { type: 'permission', message: `denied with ${API_KEY}`, status: 403 },
      }),
    )
    expect(failed.draft?.type).toBe('tool.result')
    expect(payloadOf(failed.draft)).toEqual({
      callId: 'call_2',
      name: 'shell',
      ok: false,
      error: {
        class: 'needs_approval',
        code: 'harness_permission',
        message: 'denied with [redacted]',
        status: 403,
      },
      content: [],
    })
  })

  test('maps a failed step into an error event', () => {
    const map = mapper()
    const failed = map.map(
      event('session.step.failed', {
        assistantMessageID: 'msg_1',
        error: { type: 'timeout', message: 'model timed out', status: 504 },
      }),
    )
    expect(failed.draft?.type).toBe('error')
    expect(payloadOf(failed.draft)).toEqual({
      class: 'retryable',
      code: 'model_endpoint_timeout',
      message: 'Model endpoint timed out',
      status: 504,
      stepId: 'msg_1',
    })
    expect(failed.terminal).toBe('failed')
  })

  test('execution failures are terminal and carry the retry hint', () => {
    const map = mapper()
    const failed = map.map(
      event('session.execution.failed', {
        error: { type: 'rate', message: 'slow down', status: 429, retryAfterMs: 1500 },
      }),
    )
    expect(failed.terminal).toBe('failed')
    expect(failed.draft?.type).toBe('error')
    expect(payloadOf(failed.draft)).toEqual({
      class: 'retryable',
      code: 'model_endpoint_rate_limited',
      message: 'Model endpoint rate limited the request',
      status: 429,
      retryAfterMs: 1500,
    })
  })

  test('maps successful and interrupted execution outcomes', () => {
    const map = mapper()
    map.map(event('session.text.ended', { assistantMessageID: 'msg_1', text: 'Done' }))
    map.map(event('session.step.ended', { assistantMessageID: 'msg_1', finish: 'stop' }))
    const succeeded = map.map(event('session.execution.succeeded', {}))
    expect(succeeded.terminal).toBe('succeeded')
    expect(succeeded.draft?.type).toBe('diagnostic')
    expect(payloadOf(succeeded.draft)).toEqual({ kind: 'execution.succeeded' })

    const interrupted = map.map(event('session.execution.interrupted', { reason: 'user' }))
    expect(interrupted.terminal).toBe('interrupted')
    expect(interrupted.draft?.type).toBe('diagnostic')
    expect(payloadOf(interrupted.draft)).toEqual({ kind: 'execution.interrupted', reason: 'user' })
  })

  test('maps retry scheduling', () => {
    const map = mapper()
    const retry = map.map(event('session.retry.scheduled', { attempt: 2, delay: 1000, error: { type: 'network' } }))
    expect(retry.draft?.type).toBe('retry.scheduled')
    expect(payloadOf(retry.draft)).toEqual({
      attempt: 2, delay: 1000,
      error: { class: 'retryable', code: 'model_endpoint_transport', message: 'Model endpoint could not be reached' },
    })
  })

  test('ignores unknown vendor events instead of guessing', () => {
    const map = mapper()
    expect(map.map(event('session.something.new', {})).draft).toBeNull()
    expect(map.map({ type: 'no-data' }).draft).toBeNull()
  })

  test('payloads stay JSON-safe: circular or BigInt values become undefined', () => {
    const map = mapper()
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const called = map.map(event('session.tool.called', { id: 'call_1', input: circular, executed: false }))
    expect(payloadOf(called.draft).input).toBeUndefined()

    const big = map.map(event('session.tool.called', { id: 'call_1', input: { n: 1n }, executed: false }))
    expect(payloadOf(big.draft).input).toBeUndefined()

    for (const draft of [called.draft, big.draft]) {
      expect(() => JSON.stringify(draft)).not.toThrow()
    }
  })

  test('a long tool loop maps every call and keeps names attached', () => {
    const map = mapper()
    const rounds = 250
    const names = new Set<string>()
    let resultCount = 0

    for (let index = 0; index < rounds; index += 1) {
      const id = `call_${index}`
      names.add(`tool_${index % 3}`)
      expect(map.map(event('session.tool.input.started', { id, name: `tool_${index % 3}` })).draft).toBeNull()
      const called = map.map(event('session.tool.called', { id, input: { index }, executed: true }))
      expect(payloadOf(called.draft).callId).toBe(id)
      expect(payloadOf(called.draft).name).toBe(`tool_${index % 3}`)
      const result = map.map(event('session.tool.success', { id, content: [{ type: 'text', text: String(index) }] }))
      expect(payloadOf(result.draft).name).toBe(`tool_${index % 3}`)
      resultCount += 1
    }

    expect(resultCount).toBe(rounds)
    expect(map.toolName(`call_${rounds - 1}`)).toBe(`tool_${(rounds - 1) % 3}`)
  })

  test('mapper instances keep per-run tool names separate', () => {
    const first = mapper()
    const second = mapper()
    first.map(event('session.tool.input.started', { id: 'call_1', name: 'read' }))
    expect(second.toolName('call_1')).toBeUndefined()
  })
})

describe('vendor error classification (R9)', () => {
  test('classifies retryable, approval and fatal errors', async () => {
    const { classifyVendorError, toContractError } = await import('../src/error-mapping.js')
    expect(classifyVendorError({ type: 'network' })).toBe('retryable')
    expect(classifyVendorError({ type: 'rate_limit', status: 429 })).toBe('retryable')
    expect(classifyVendorError({ type: 'server', status: 503 })).toBe('retryable')
    expect(classifyVendorError({ type: 'permission' })).toBe('needs_approval')
    expect(classifyVendorError({ type: 'auth', status: 401 })).toBe('fatal')
    expect(classifyVendorError(undefined)).toBe('fatal')

    const retryable = toContractError({ type: 'timeout', message: 'later' })
    expect(retryable.kind).toBe('retryable')
    expect(retryable.code).toBe('model_endpoint_timeout')

    const fatal = toContractError({ type: 'auth', message: `bad key ${API_KEY}` }, [API_KEY])
    expect(fatal.kind).toBe('fatal')
    expect(fatal.message).not.toContain(API_KEY)
  })
})
