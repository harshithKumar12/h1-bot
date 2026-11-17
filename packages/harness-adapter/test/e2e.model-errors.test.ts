import { describe, expect, test } from 'bun:test'
import { InMemoryPermission, InMemorySecrets } from '@h1bot/contracts'
import { fixture } from '../../runtime/test/helpers.js'
import { createHarnessAdapter } from '../src/adapter.js'
import { TEST_MODEL_ID, TEST_MODEL_REF, TEST_PROVIDER_ID, TEST_SECRET_KEY, testProviders } from './fixtures.js'

// Like the existing real-core suite, this needs the nested vendored workspace installed.
const e2e = process.env.H1BOT_HARNESS_E2E === '1' ? test : test.skip
const KEY = 'sk-endpoint-e2e-test-key'
const PRIVATE_ENDPOINT = 'https://private-endpoint.example/v1'

const chunk = (delta: unknown, finish: string | null) => ({
  id: 'chatcmpl-endpoint-test', object: 'chat.completion.chunk', created: 1,
  model: TEST_MODEL_ID, choices: [{ index: 0, delta, finish_reason: finish }],
})

function completion(): Response {
  return new Response([
    `data: ${JSON.stringify(chunk({ role: 'assistant', content: 'Finished the work.' }, null))}\n\n`,
    `data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`,
    'data: [DONE]\n\n',
  ].join(''), { headers: { 'content-type': 'text/event-stream' } })
}

function rejected(status: number, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { message: `rejected ${KEY} at ${PRIVATE_ENDPOINT}`, type: 'endpoint_error' } }, { status, headers })
}

async function scenario(reply: (attempt: number) => Response, maxStepAttempts = 3) {
  const requestedAt: number[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith('/chat/completions')) return new Response(null, { status: 404 })
      await request.json()
      requestedAt.push(Date.now())
      return reply(requestedAt.length)
    },
  })
  const secrets = new InMemorySecrets()
  await secrets.set(TEST_SECRET_KEY, KEY)
  const endpoint = `http://127.0.0.1:${server.port}/v1`
  const harness = createHarnessAdapter({
    secrets, permission: new InMemoryPermission(), providers: testProviders(),
    providerOverrides: { [TEST_PROVIDER_ID]: { baseUrl: endpoint, reasoningEffort: null } },
  })
  const h = await fixture({ harness, secrets, retryBaseDelayMs: 2 })
  try {
    const bot = await h.runtime.createBot({ name: 'Real endpoint test', model: TEST_MODEL_REF })
    const task = await h.runtime.createTask({
      botId: bot.id, goal: 'Finish the work', workspaceDir: h.workspace,
      model: TEST_MODEL_REF, permissionLevel: 'workspace_write',
    }, { maxStepAttempts, stepTimeoutMs: 60_000 })
    const result = await h.runtime.runTask(task.id)
    const stored = await h.runtime.getTask(task.id)
    const history = await h.runtime.history(task.id)
    expect(JSON.stringify({ stored, history })).not.toContain(KEY)
    expect(JSON.stringify({ stored, history })).not.toContain(PRIVATE_ENDPOINT)
    expect(JSON.stringify({ stored, history })).not.toContain(endpoint)
    return { result, stored, history, requestedAt }
  } finally {
    await h.close()
    await server.stop(true)
  }
}

describe('model endpoint errors through the real embedded core and durable runtime', () => {
  e2e('429 then 200 retries after Retry-After and only then becomes Done', async () => {
    const run = await scenario((attempt) => attempt === 1 ? rejected(429, { 'retry-after': '1' }) : completion())
    expect(run.result.status).toBe('done')
    expect(run.requestedAt).toHaveLength(2)
    expect(run.requestedAt[1]! - run.requestedAt[0]!).toBeGreaterThanOrEqual(1000)
    const retries = run.history.filter((event) => event.type === 'retry.scheduled')
    expect(retries).toHaveLength(1)
    expect(retries[0]?.payload).toMatchObject({ delayMs: 1000 })
    expect(run.history.filter((event) => event.type === 'task.state' && (event.payload as { to?: string }).to === 'done')).toHaveLength(1)
  }, 90_000)

  e2e('repeated 429 uses exactly the runtime budget and never becomes Done', async () => {
    const run = await scenario(() => rejected(429))
    expect(run.result.status).toBe('failed')
    expect(run.requestedAt).toHaveLength(3)
    expect(run.stored?.lastError?.message).toContain('retry budget exhausted after 3 attempts')
    expect(run.history.filter((event) => event.type === 'retry.scheduled')).toHaveLength(2)
    expect(run.history.some((event) => event.type === 'task.state' && (event.payload as { to?: string }).to === 'done')).toBe(false)
  }, 90_000)

  e2e('503 honors an HTTP-date Retry-After before recovering', async () => {
    let permittedAt = 0
    const run = await scenario((attempt) => {
      if (attempt !== 1) return completion()
      const date = new Date(Date.now() + 2000).toUTCString()
      permittedAt = Date.parse(date)
      return rejected(503, { 'retry-after': date })
    })
    expect(run.result.status).toBe('done')
    expect(run.requestedAt).toHaveLength(2)
    expect(run.requestedAt[1]!).toBeGreaterThanOrEqual(permittedAt)
  }, 90_000)

  for (const status of [401, 403, 402]) {
    e2e(`${status} fails once, with a safe fatal-needs-user reason`, async () => {
      const run = await scenario(() => rejected(status))
      expect(run.result.status).toBe('failed')
      expect(run.requestedAt).toHaveLength(1)
      expect(run.stored?.lastError).toEqual({ kind: 'fatal', code: 'model_endpoint_rejected', message: 'Model endpoint rejected the request' })
      expect(run.history.some((event) => event.type === 'error' && (event.payload as { needsUser?: boolean }).needsUser)).toBe(true)
    }, 90_000)
  }

  for (const [name, response] of Object.entries({
    empty: () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    malformed: () => new Response('data: {bad-json}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
  })) {
    e2e(`${name} 200 response retries once, then fails instead of Done`, async () => {
      const run = await scenario(response, 5)
      expect(run.result.status).toBe('failed')
      expect(run.requestedAt).toHaveLength(2)
      expect(run.stored?.lastError?.message).toBe('Model endpoint returned an empty or malformed response')
    }, 90_000)
  }
})
