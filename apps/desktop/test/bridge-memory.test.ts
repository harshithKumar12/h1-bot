import { describe, expect, it } from 'vitest'
import { LocalApiClient } from '../src/bridge/http'
import { HttpMemoryClient } from '../src/bridge/memory'

const TARGET = { url: 'http://127.0.0.1:49152', token: 'launch-token-0123456789' }

interface Call {
  readonly url: string
  readonly method: string
  readonly body?: string
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    body: null,
  } as unknown as Response
}

function make(response: unknown = {}): { client: HttpMemoryClient; calls: Call[] } {
  const calls: Call[] = []
  const api = new LocalApiClient(TARGET, {
    fetchImpl: async (url, init) => {
      calls.push({
        url,
        method: String(init.method),
        ...(typeof init.body === 'string' ? { body: init.body } : {}),
      })
      return jsonResponse(response)
    },
  })
  return { client: new HttpMemoryClient(api), calls }
}

function request(call: Call): string {
  const url = new URL(call.url)
  return `${call.method} ${url.pathname}${url.search}`
}

describe('memory bridge routes', () => {
  it('drives every memory route the panel uses', async () => {
    const { client, calls } = make({})

    await client.status('bot_1')
    await client.optIn('bot_1', true)
    await client.search('bot_1', 'release notes')
    await client.update('mem_1', { value: { tone: 'warm' } })
    await client.remove('mem_1')
    await client.forgetAll('bot_1')
    await client.exportBot('bot_1')
    await client.workflows('bot_1')
    await client.setWorkflowStatus('mem_1', 'bot_1', 'confirm')

    expect(calls.map(request)).toEqual([
      'GET /api/memory?botId=bot_1',
      'PUT /api/memory/opt-in',
      'GET /api/memory/search?botId=bot_1&q=release+notes',
      'PATCH /api/memory/mem_1',
      'DELETE /api/memory/mem_1',
      'POST /api/memory/forget',
      'GET /api/memory/export?botId=bot_1',
      'GET /api/memory/workflows?botId=bot_1',
      'POST /api/memory/workflows/mem_1/confirm',
    ])
    expect(calls[1]?.body).toBe(JSON.stringify({ botId: 'bot_1', enabled: true }))
    expect(calls[3]?.body).toBe(JSON.stringify({ value: { tone: 'warm' } }))
    expect(calls[8]?.body).toBe(JSON.stringify({ botId: 'bot_1' }))
  })

  it('reads the delete and forget counts out of the responses', async () => {
    const removed = make({ deleted: true })
    await expect(removed.client.remove('mem_1')).resolves.toBe(true)

    const forgotten = make({ deleted: 3 })
    await expect(forgotten.client.forgetAll('bot_1')).resolves.toBe(3)
  })

  it('encodes ids that contain a slash', async () => {
    const { client, calls } = make({})

    await client.setWorkflowStatus('wf/1', 'bot/1', 'dismiss')

    expect(request(calls[0] as Call)).toBe('POST /api/memory/workflows/wf%2F1/dismiss')
    expect(calls[0]?.body).toBe(JSON.stringify({ botId: 'bot/1' }))
  })
})
