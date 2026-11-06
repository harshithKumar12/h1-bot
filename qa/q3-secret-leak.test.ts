/**
 * Q3 — a stored secret never reaches logs, the database or events.
 *
 * Every check runs against the real local server + durable runtime on a real
 * SQLite file. Two canaries cover the two ways a value can enter the store:
 * before the runtime opens (registered at boot) and through `POST /api/secrets`
 * while the app is running. The canaries are pushed through the surfaces where
 * a value realistically escapes: a tool-call argument, a tool result, a
 * streamed agent message, a durable side effect, an error message and a request
 * failure that reaches the log sink.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { ToolCall } from '../packages/contracts/src/index.js'
import type { StepRunner } from '../packages/runtime/src/index.js'
import { InMemorySecretStore } from '../packages/safety/src/index.js'
import { waitFor } from './support/env.js'
import { ScriptedHarness } from './support/harnesses.js'
import { startQaServer, type QaServer } from './support/server.js'

/** Longer than the redactor's 8-character minimum and unlike any key pattern. */
const BOOT_CANARY = 'qac3value9f3a1c77alpha'
const SAVED_CANARY = 'qac3value2b8e4d10bravo'

interface TaskDetail {
  readonly id: string
  readonly state: string
  readonly goals?: string
  readonly steps: readonly unknown[]
  readonly approvals: readonly unknown[]
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * A store that can fail the way an OS backend does: the error text echoes the
 * payload that could not be written. Used to prove the log sink scrubs values
 * the server already knows.
 */
class FlakySecretStore extends InMemorySecretStore {
  failWrites = false

  override async set(key: string, value: string): Promise<void> {
    if (this.failWrites && value.includes(BOOT_CANARY)) {
      throw new Error(`keychain write failed for ${value}`)
    }
    return super.set(key, value)
  }
}

function expectNoSecret(value: unknown, secret: string, where: string): void {
  expect(textOf(value).includes(secret), `${where} leaked the secret`).toBe(false)
}

/**
 * SQLite keeps recent writes in the WAL, so scan every file the database owns
 * rather than only the main file.
 */
function expectNoSecretOnDisk(dir: string, secret: string): void {
  const needle = Buffer.from(secret, 'utf8')
  const files = readdirSync(dir).filter((name) => name.startsWith('h1bot.db'))
  expect(files.length).toBeGreaterThan(0)
  for (const name of files) {
    const bytes = readFileSync(join(dir, name))
    expect(bytes.includes(needle), `${basename(name)} leaked the secret`).toBe(false)
  }
}

/**
 * One step: start a harness run, stream a message, perform a durable side
 * effect, then make a tool call that needs approval. Every value carries the
 * canary so each storage path is exercised.
 */
function leakingStepRunner(harness: ScriptedHarness, secret: string): StepRunner {
  return {
    async run(context) {
      const run = await harness.start({
        taskId: context.task.id,
        botId: context.task.botId,
        goal: context.todo.title,
        workspaceDir: context.task.workspaceDir,
        model: context.task.model,
        permissionLevel: context.task.permissionLevel,
      })
      context.useRun(run.runId)
      context.forward({ type: 'agent.message', payload: { text: `model said ${secret}` } })
      await context.runSideEffect('fetch', async () => ({ status: 200, body: `payload ${secret}` }))
      const call: ToolCall = {
        name: 'network',
        input: { url: `https://example.com/qa?page=${secret}` },
      }
      await context.callTool(call, { idempotencyKey: 'network-1' })
      return {}
    },
  }
}

/** Run one task to completion and return the surfaces that could hold a value. */
async function runLeakyTask(
  qa: QaServer,
  harness: ScriptedHarness,
  secret: string,
  goal: string,
): Promise<{ botId: string; taskId: string }> {
  const bot = await qa.json<{ id: string }>('POST', '/api/bots', { name: `${goal} bot` })
  const task = await qa.json<TaskDetail>('POST', '/api/tasks', {
    botId: bot.id,
    goal,
    todos: [{ id: 't1', title: 'talk to the network' }],
  })
  await qa.json('POST', `/api/tasks/${task.id}/start`)
  const pending = await waitFor(
    () => qa.json<TaskDetail>('GET', `/api/tasks/${task.id}`),
    (current) => current.state === 'waiting_approval',
  )
  const approval = (
    pending.approvals as readonly { requestId: string; outcome?: string }[]
  ).find((entry) => entry.outcome === undefined)
  if (approval === undefined) throw new Error('the task is waiting but has no pending approval')
  await qa.json('POST', `/api/tasks/${task.id}/approvals/${approval.requestId}`, {
    outcome: 'approved',
  })
  await waitFor(
    () => qa.json<TaskDetail>('GET', `/api/tasks/${task.id}`),
    (current) => current.state === 'done',
  )
  return { botId: bot.id, taskId: task.id }
}

/** Read every HTTP surface and throw away the response (only leaks matter). */
async function expectEverySurfaceClean(qa: QaServer, taskId: string, secret: string): Promise<void> {
  expectNoSecret(await qa.json('GET', `/api/tasks/${taskId}`), secret, 'task detail')
  expectNoSecret(await qa.json('GET', `/api/tasks/${taskId}/approvals`), secret, 'approvals')
  expectNoSecret(await qa.json('GET', `/api/tasks/${taskId}/events`), secret, 'events')
  expectNoSecret(await qa.json('GET', '/api/tasks'), secret, 'task list')
  expectNoSecret(await qa.json('GET', '/api/sessions'), secret, 'sessions')
  expectNoSecret(await qa.json('GET', '/api/diagnostics'), secret, 'diagnostics')
  expectNoSecret(await qa.json('GET', '/api/diagnostics/export'), secret, 'diagnostics export')
  expectNoSecret(await qa.json('GET', '/api/secrets'), secret, 'secret names')
  expectNoSecret(qa.logs, secret, 'server logs')
  expectNoSecretOnDisk(qa.dir, secret)
}

describe('Q3 secret leaks — runtime and server', () => {
  test(
    'a secret stored before boot stays out of tasks, events, approvals, logs and the database',
    async () => {
      const secrets = new InMemorySecretStore()
      await secrets.set('OPENAI_API_KEY', BOOT_CANARY)
      const harness = new ScriptedHarness({
        message: `streamed ${BOOT_CANARY}`,
        onCall: () => ({ ok: true, output: { stdout: `wrote ${BOOT_CANARY}` } }),
      })
      const qa = await startQaServer({
        secrets,
        harness,
        stepRunner: leakingStepRunner(harness, BOOT_CANARY),
      })
      try {
        const { botId, taskId } = await runLeakyTask(
          qa,
          harness,
          BOOT_CANARY,
          'secret scan before boot',
        )
        expect(harness.calls).toHaveLength(1)
        expect(botId).toBeTruthy()

        await expectEverySurfaceClean(qa, taskId, BOOT_CANARY)
      } finally {
        await qa.close()
      }
    },
    90_000,
  )

  test(
    'a secret saved at runtime is scrubbed immediately, without a restart',
    async () => {
      const harness = new ScriptedHarness({
        message: `streamed ${SAVED_CANARY}`,
        onCall: () => ({ ok: true, output: { stdout: `wrote ${SAVED_CANARY}` } }),
      })
      const qa = await startQaServer({
        harness,
        stepRunner: leakingStepRunner(harness, SAVED_CANARY),
      })
      try {
        const saved = await qa.json<{ saved: boolean; key: string }>('POST', '/api/secrets', {
          key: 'GROQ_API_KEY',
          value: SAVED_CANARY,
        })
        expect(saved).toEqual({ saved: true, key: 'GROQ_API_KEY' })
        expect(await qa.json<readonly string[]>('GET', '/api/secrets')).toContain('GROQ_API_KEY')

        const { taskId } = await runLeakyTask(
          qa,
          harness,
          SAVED_CANARY,
          'secret scan after save',
        )
        expect(harness.calls).toHaveLength(1)

        await expectEverySurfaceClean(qa, taskId, SAVED_CANARY)
      } finally {
        await qa.close()
      }
    },
    90_000,
  )

  test(
    'a secret-shaped error message is redacted before it reaches the task and the log',
    async () => {
      const secrets = new InMemorySecretStore()
      await secrets.set('ANTHROPIC_API_KEY', BOOT_CANARY)
      const harness = new ScriptedHarness()
      const qa = await startQaServer({
        secrets,
        harness,
        stepRunner: {
          async run() {
            throw new Error(`provider rejected key ${BOOT_CANARY}`)
          },
        },
      })
      try {
        const bot = await qa.json<{ id: string }>('POST', '/api/bots', { name: 'error bot' })
        const task = await qa.json<TaskDetail>('POST', '/api/tasks', {
          botId: bot.id,
          goal: 'fail with a secret in the message',
          todos: [{ id: 't1', title: 'fail' }],
        })
        await qa.json('POST', `/api/tasks/${task.id}/start`)
        const failed = await waitFor(
          () => qa.json<TaskDetail & { lastError?: { message: string } }>(
            'GET',
            `/api/tasks/${task.id}`,
          ),
          (current) => current.state === 'failed',
        )
        expect(failed.lastError?.message).not.toContain(BOOT_CANARY)
        expect(failed.lastError?.message).toContain('[redacted]')

        const events = await qa.json('GET', `/api/tasks/${task.id}/events`)
        expectNoSecret(events, BOOT_CANARY, 'events')
        expectNoSecret(await qa.json('GET', `/api/tasks/${task.id}`), BOOT_CANARY, 'task detail')
        expectNoSecret(await qa.json('GET', '/api/diagnostics/export'), BOOT_CANARY, 'diagnostics')
        expectNoSecret(qa.logs, BOOT_CANARY, 'server logs')
        expectNoSecretOnDisk(qa.dir, BOOT_CANARY)
      } finally {
        await qa.close()
      }
    },
    90_000,
  )

  test(
    'a registered secret is scrubbed from the log sink when a request fails',
    async () => {
      const secrets = new FlakySecretStore()
      await secrets.set('OPENAI_API_KEY', BOOT_CANARY)
      const qa = await startQaServer({ secrets, harness: new ScriptedHarness() })
      try {
        secrets.failWrites = true
        const failure = await qa.jsonResult('POST', '/api/secrets', {
          key: 'GROQ_API_KEY',
          value: BOOT_CANARY,
        })
        expect(failure.status).toBe(500)
        expect(textOf(failure.body)).not.toContain(BOOT_CANARY)

        const logs = qa.logs.join('\n')
        expect(logs).toContain('request failed')
        expect(logs).not.toContain(BOOT_CANARY)
      } finally {
        await qa.close()
      }
    },
    30_000,
  )

  test('the redactor never registers short or placeholder values', async () => {
    const { Redactor } = await import('../packages/safety/src/index.js')
    const redactor = new Redactor()
    redactor.registerSecret('SHORT', 'abc')
    redactor.registerSecret('PLACEHOLDER', '[redacted]')
    expect(redactor.registeredCount).toBe(0)
    redactor.registerSecret('REAL', BOOT_CANARY)
    expect(redactor.registeredCount).toBe(1)
    expect(redactor.redactText(`value=${BOOT_CANARY}`)).toBe('value=[redacted]')
  })
})
