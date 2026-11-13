import { describe, expect, it } from 'vitest'
import { LocalApiClient } from '../src/bridge/http'
import { HttpDesktopBackend } from '../src/bridge/live'
import { HttpPairingClient, HttpSettingsClient } from '../src/bridge/pairing'

const TARGET = { url: 'http://127.0.0.1:49152', token: 'launch-token-0123456789' }
const LINKS = {
  website: 'https://h1bot.test',
  pricing: 'https://h1bot.test/pricing',
  download: 'https://h1bot.test/download',
  account: 'https://h1bot.test/account',
  computers: 'https://h1bot.test/account/computers',
  pairing: 'https://h1bot.test/device',
}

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

function makeClient(response: unknown = {}): { client: LocalApiClient; calls: Call[] } {
  const calls: Call[] = []
  const client = new LocalApiClient(TARGET, {
    fetchImpl: async (url, init) => {
      calls.push({
        url,
        method: String(init.method),
        ...(typeof init.body === 'string' ? { body: init.body } : {}),
      })
      return jsonResponse(response)
    },
  })
  return { client, calls }
}

function request(call: Call): string {
  const url = new URL(call.url)
  return `${call.method} ${url.pathname}${url.search}`
}

describe('desktop bridge routes', () => {
  it('calls checkpoint, workspace and MCP routes with encoded ids', async () => {
    const { client, calls } = makeClient()
    const backend = new HttpDesktopBackend(client, LINKS, () => 0)

    await backend.listCheckpoints('task_1')
    await backend.checkpointDiff('task_1', 'cp_1')
    await backend.revertCheckpoint('task_1', 'cp_1')
    await backend.workspaceTree('bot_1', { path: 'src', depth: 2 })
    await backend.listMcpServers()

    expect(calls.map(request)).toEqual([
      'GET /api/tasks/task_1/checkpoints',
      'GET /api/tasks/task_1/checkpoints/cp_1/diff',
      'POST /api/tasks/task_1/checkpoints/cp_1/revert',
      'GET /api/workspace/tree?botId=bot_1&path=src&depth=2',
      'GET /api/automation/mcp/servers',
    ])
    expect(calls[2]?.body).toBe(JSON.stringify({ confirm: true }))
  })

  it('omits optional workspace query values and encodes task ids', async () => {
    const { client, calls } = makeClient()
    const backend = new HttpDesktopBackend(client, LINKS, () => 0)

    await backend.listCheckpoints('task/with slash')
    await backend.workspaceTree('bot_1')

    expect(request(calls[0] as Call)).toBe('GET /api/tasks/task%2Fwith%20slash/checkpoints')
    expect(request(calls[1] as Call)).toBe('GET /api/workspace/tree?botId=bot_1')
  })

  it('drives trigger and workflow routes', async () => {
    const { client, calls } = makeClient({ id: 'thing_1' })
    const backend = new HttpDesktopBackend(client, LINKS, () => 0)

    await backend.listTriggers()
    await backend.createTrigger({ kind: 'schedule', name: 'Morning', cron: '0 9 * * *' })
    await backend.setTriggerEnabled('trig_1', false)
    await backend.fireTrigger('trig_1', { source: 'test' }, 'idem-1')
    await backend.deleteTrigger('trig_1')

    await backend.listWorkflows()
    await backend.createWorkflow({ name: 'Weekly', steps: [] })
    await backend.runWorkflow('wf_1', { input: true }, 'idem-2')
    await backend.deleteWorkflow('wf_1')

    expect(calls.map(request)).toEqual([
      'GET /api/automation/triggers',
      'POST /api/automation/triggers',
      'PATCH /api/automation/triggers/trig_1',
      'POST /api/automation/triggers/trig_1/fire',
      'DELETE /api/automation/triggers/trig_1',
      'GET /api/automation/workflows',
      'POST /api/automation/workflows',
      'POST /api/automation/workflows/wf_1/run',
      'DELETE /api/automation/workflows/wf_1',
    ])
    expect(calls[1]?.body).toBe(
      JSON.stringify({ kind: 'schedule', name: 'Morning', cron: '0 9 * * *' }),
    )
    expect(calls[2]?.body).toBe(JSON.stringify({ enabled: false }))
    expect(calls[3]?.body).toBe(JSON.stringify({ payload: { source: 'test' }, idempotencyKey: 'idem-1' }))
    expect(calls[7]?.body).toBe(JSON.stringify({ input: { input: true }, idempotencyKey: 'idem-2' }))
  })

  it('reads the pairing summary and the live status from the local server', async () => {
    const { client, calls } = makeClient({
      state: 'paired',
      paired: true,
      accountId: 'acct_1',
      credentialExpiresAt: 99,
      error: null,
    })
    const pairing = new HttpPairingClient(client)

    await expect(pairing.summary()).resolves.toEqual({
      state: 'paired',
      paired: true,
      accountId: 'acct_1',
      credentialExpiresAt: 99,
      error: null,
    })
    await expect(pairing.status()).resolves.toEqual({
      state: 'paired',
      paired: true,
      accountId: 'acct_1',
      credentialExpiresAt: 99,
      error: null,
    })
    expect(calls.map(request)).toEqual(['GET /api/pairing', 'GET /api/pairing/status'])
  })

  it('redeems a typed code, retries a stored credential and reads settings', async () => {
    const { client, calls } = makeClient({ paired: true })
    const pairing = new HttpPairingClient(client)
    const settings = new HttpSettingsClient(client)

    await pairing.redeem('abcd-2345')
    await pairing.check()
    await settings.read()
    await settings.save({
      modelEndpoint: 'https://endpoint.example/v1',
      model: { provider: 'openai-compatible', model: 'their-model' },
    })
    await settings.test({ modelEndpoint: 'https://endpoint.example/v1' })

    expect(calls.map(request)).toEqual([
      'POST /api/pairing/redeem',
      'POST /api/pairing/retry',
      'GET /api/settings',
      'PATCH /api/settings',
      'POST /api/settings/test',
    ])
    // The app redeems the website's code; it never mints one with the device.
    expect(calls[0]?.body).toBe(JSON.stringify({ code: 'abcd-2345' }))
    expect(calls[3]?.body).toBe(
      JSON.stringify({
        modelEndpoint: 'https://endpoint.example/v1',
        model: { provider: 'openai-compatible', model: 'their-model' },
      }),
    )
    expect(calls[4]?.body).toBe(JSON.stringify({ modelEndpoint: 'https://endpoint.example/v1' }))
  })
})
