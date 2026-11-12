import { describe, expect, test } from 'bun:test'
import { redactModelExchange } from '../src/context/model-audit.js'

describe('redactModelExchange (HX11)', () => {
  test('redacts secrets in the prompt and the response but keeps counts and the model id', () => {
    const apiKey = 'sk-live-abcdef0123456789'
    const registered = 'registered-secret-value-12345'
    const github = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'

    const audit = redactModelExchange({
      model: 'deepseek-chat',
      prompt: `Call the API with ${apiKey} and ${registered}.`,
      response: `Authorization: Bearer ${jwt}\nUse password=hunter2hunter2.\nAlso ${github}`,
      tokensIn: 120,
      tokensOut: 340,
      durationMs: 1500.4,
      secrets: [registered],
    })

    expect(audit.type).toBe('model_call')
    expect(audit.payload.prompt).toContain('[redacted]')
    expect(audit.payload.prompt).toContain('Call the API with')
    expect(audit.payload.response).toContain('[redacted]')
    expect(audit.payload.tokensIn).toBe(120)
    expect(audit.payload.tokensOut).toBe(340)
    expect(audit.payload.model).toBe('deepseek-chat')
    expect(audit.payload.durationMs).toBe(1500)

    const serialized = JSON.stringify(audit)
    for (const secret of [apiKey, registered, github, jwt, 'hunter2hunter2']) {
      expect(serialized).not.toContain(secret)
    }
    expect(audit.payload.prompt).not.toContain(apiKey)
    expect(audit.payload.response).not.toContain(github)
  })

  test('defaults missing counts and duration to zero instead of NaN', () => {
    const audit = redactModelExchange({ model: 'deepseek-chat', prompt: 'hi', response: 'hello' })
    expect(audit.payload).toEqual({
      prompt: 'hi',
      response: 'hello',
      tokensIn: 0,
      tokensOut: 0,
      model: 'deepseek-chat',
      durationMs: 0,
    })
  })
})
