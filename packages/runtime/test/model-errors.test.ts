import { describe, expect, spyOn, test } from 'bun:test'
import { InMemoryPermission, InMemorySecrets } from '@h1bot/contracts'
import { createHarnessAdapter } from '../../harness-adapter/src/adapter.js'
import type { VendorEvent } from '../../harness-adapter/src/types.js'
import { completionEvents, TEST_MODEL_REF, TEST_SECRET_KEY, testProviders } from '../../harness-adapter/test/fixtures.js'
import { fixture } from './helpers.js'

const KEY = 'sk-model-error-test-key'
const ENDPOINT = 'https://private-model-endpoint.example/v1'

async function endpointFixture(script: (attempt: number) => VendorEvent[], retryBaseDelayMs = 2) {
  const secrets = new InMemorySecrets()
  await secrets.set(TEST_SECRET_KEY, KEY)
  let attempts = 0
  const harness = createHarnessAdapter({
    secrets, permission: new InMemoryPermission(), providers: testProviders(),
    core: async ({ onEvent }) => ({
      async start() {
        attempts += 1
        const events = script(attempts)
        queueMicrotask(() => { for (const event of events) onEvent(event) })
        return { sessionId: `session_${attempts}` }
      },
      async interrupt() {},
      async close() {},
    }),
  })
  const h = await fixture({ harness, secrets, retryBaseDelayMs })
  const bot = await h.runtime.createBot({ name: 'Endpoint test', model: TEST_MODEL_REF })
  const task = await h.runtime.createTask({
    botId: bot.id, goal: 'Finish the work', workspaceDir: h.workspace,
    model: TEST_MODEL_REF, permissionLevel: 'workspace_write',
  }, { maxStepAttempts: 5 })
  return { ...h, bot, task, attempts: () => attempts }
}

function failure(type: string, status?: number, retryAfterMs?: number): VendorEvent[] {
  return [{
    type: 'session.step.failed',
    data: { error: { type, status, retryAfterMs, message: `rejected ${KEY} at ${ENDPOINT}`, response: 'private response' } },
  }, ...completionEvents()]
}

describe('model endpoint failures', () => {
  for (const [name, events] of Object.entries({
    empty: [{ type: 'session.execution.succeeded', data: {} }],
    malformed: failure('provider.invalid-output'),
  })) {
    test(`an ${name} response retries once and never completes a task as Done`, async () => {
      const h = await endpointFixture(() => events)
      try {
        expect((await h.runtime.runTask(h.task.id)).status).toBe('failed')
        expect(h.attempts()).toBe(2)
        const history = await h.runtime.history(h.task.id)
        expect(history.some((event) => event.type === 'task.state' && (event.payload as { to?: string }).to === 'done')).toBe(false)
        expect(history.some((event) => event.type === 'tool.call')).toBe(false)
        expect((await h.runtime.getTask(h.task.id))?.lastError?.message).toBe('Model endpoint returned an empty or malformed response')
        expect((await h.runtime.listSteps(h.task.id))[0]?.state).toBe('failed')
      } finally { await h.close() }
    })
  }

  for (const status of [401, 403, 402]) {
    test(`${status} fails once as fatal-needs-user and persists only the safe reason`, async () => {
      const h = await endpointFixture(() => failure('provider.auth', status))
      try {
        const result = await h.runtime.runTask(h.task.id)
        expect(result.status).toBe('failed')
        expect(result.error).toEqual({ kind: 'fatal', code: 'model_endpoint_rejected', message: 'Model endpoint rejected the request' })
        expect(h.attempts()).toBe(1)
        const history = await h.runtime.history(h.task.id)
        expect(history.some((event) => event.type === 'error' && (event.payload as { needsUser?: boolean }).needsUser)).toBe(true)
        expect(history.some((event) => event.type === 'retry.scheduled' || event.type === 'approval.requested')).toBe(false)
        const persisted = JSON.stringify({ history, task: await h.runtime.getTask(h.task.id), steps: await h.runtime.listSteps(h.task.id) })
        expect(persisted).not.toContain(KEY)
        expect(persisted).not.toContain(ENDPOINT)
        expect(persisted).not.toContain('private response')
      } finally { await h.close() }
    })
  }

  for (const status of [429, 500, 501, 502, 503, 504, 599]) {
    test(`repeated ${status} exhausts the configured budget, never Done`, async () => {
      const h = await endpointFixture(() => failure('provider.internal', status))
      try {
        const result = await h.runtime.runTask(h.task.id)
        expect(result.status).toBe('failed')
        expect(result.error?.message).toContain('retry budget exhausted after 5 attempts')
        expect(h.attempts()).toBe(5)
        const history = await h.runtime.history(h.task.id)
        expect(history.filter((event) => event.type === 'retry.scheduled')).toHaveLength(4)
        expect(history.some((event) => event.type === 'error' &&
          (event.payload as { message?: string }).message === result.error?.message)).toBe(true)
        expect(history.some((event) => event.type === 'task.state' && (event.payload as { to?: string }).to === 'done')).toBe(false)
      } finally { await h.close() }
    })
  }

  test('429 then a valid model completion recovers, with jitter and Retry-After respected', async () => {
    const random = spyOn(Math, 'random').mockReturnValue(0.5)
    const h = await endpointFixture((attempt) => attempt === 1 ? failure('provider.internal', 429, 30) : completionEvents(), 16)
    try {
      const result = await h.runtime.runTask(h.task.id)
      expect(result.status).toBe('done')
      expect(h.attempts()).toBe(2)
      const retries = (await h.runtime.history(h.task.id)).filter((event) => event.type === 'retry.scheduled')
      expect(retries).toHaveLength(1)
      expect(retries[0]?.payload).toMatchObject({ attempt: 1, nextAttempt: 2, delayMs: 30 })
    } finally { random.mockRestore(); await h.close() }
  })

  test('transient backoff is exponential with equal jitter, not a fixed delay', async () => {
    const random = spyOn(Math, 'random').mockReturnValue(0.5)
    const h = await endpointFixture((attempt) => attempt < 3 ? failure('provider.transport') : completionEvents(), 16)
    try {
      expect((await h.runtime.runTask(h.task.id)).status).toBe('done')
      const retries = (await h.runtime.history(h.task.id)).filter((event) => event.type === 'retry.scheduled')
      expect(retries.map((event) => (event.payload as { delayMs: number }).delayMs)).toEqual([12, 24])
    } finally { random.mockRestore(); await h.close() }
  })

  test('model timeouts retry within the budget and surface a safe timeout reason', async () => {
    const h = await endpointFixture(() => failure('provider.timeout'))
    try {
      const result = await h.runtime.runTask(h.task.id)
      expect(result.status).toBe('failed')
      expect(result.error?.message).toContain('Model endpoint timed out')
      expect(h.attempts()).toBe(5)
    } finally { await h.close() }
  })

  test('an interrupted model run cannot complete the todo', async () => {
    const h = await endpointFixture(() => [{ type: 'session.execution.interrupted', data: { reason: 'shutdown' } }])
    try {
      expect((await h.runtime.runTask(h.task.id)).status).toBe('failed')
      expect(h.attempts()).toBe(1)
      expect((await h.runtime.getTask(h.task.id))?.todos[0]?.status).not.toBe('done')
    } finally { await h.close() }
  })
})
