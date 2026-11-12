import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { InMemoryHarness, InMemoryPermission, NeedsApprovalError } from '@h1bot/contracts'
import type { StepRunner } from '../src/index.js'
import { isInternalSecretName } from '../src/index.js'
import { InMemorySecretStore } from '@h1bot/safety'
import { cleanupDir, makeTempDir, makeWorkspace, openRuntime, seedTask } from './helpers.js'

const LEGACY_SETTING = 'h1bot.approval.signing_key'
const SECRET_NAME = 'approval.signingKey'

/** Every file under `dir`, read as UTF-8 text. Used to prove no disk copy. */
function readTree(dir: string): string {
  const parts: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) {
      parts.push(readTree(full))
      continue
    }
    try {
      parts.push(readFileSync(full, 'utf8'))
    } catch {
      // A binary/WAL sidecar that is not UTF-8 cannot hold a printable key.
    }
  }
  return parts.join('\n')
}

/** A step runner that parks on the first attempt and succeeds on the second. */
function parkingRunner(): StepRunner {
  let attempts = 0
  return {
    async run() {
      attempts += 1
      if (attempts === 1) {
        throw new NeedsApprovalError('confirm deploy', {
          code: 'confirm',
          details: { toolCall: { name: 'deploy', input: { target: 'prod' } } },
        })
      }
      return {}
    },
  }
}

/** Park a task on one approval and return the request id. */
async function park(runtime: Awaited<ReturnType<typeof openRuntime>>, taskId: string): Promise<string> {
  expect((await runtime.runTask(taskId)).status).toBe('waiting_approval')
  const [request] = await runtime.listApprovals(taskId)
  if (request === undefined) throw new Error('the task did not raise an approval')
  return request.requestId
}

describe('approval signing key (L11)', () => {
  test('is generated into the credential store, and never into the database', async () => {
    const dir = makeTempDir('h1bot-key-store-')
    const secrets = new InMemorySecretStore()
    try {
      const runtime = await openRuntime(dir, { secrets })
      try {
        const key = runtime.approvalSigningKey
        expect(key.length).toBeGreaterThanOrEqual(32)

        // Durable copy: the credential store, names only through the public API.
        expect(await secrets.get(SECRET_NAME)).toBe(key)
        expect(await secrets.list()).toEqual([SECRET_NAME])

        // No copy in settings, and no copy anywhere in the data directory.
        const rows = runtime.database.all<{ key: string }>(
          'SELECT key FROM settings WHERE key LIKE ?',
          ['%approval%'],
        )
        expect(rows).toEqual([])
        expect(readTree(dir)).not.toContain(key)
      } finally {
        await runtime.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('is the same key after a restart, so a token signed before it still verifies', async () => {
    const dir = makeTempDir('h1bot-key-restart-')
    const workspace = makeWorkspace(dir)
    const secrets = new InMemorySecretStore()
    let taskId = ''
    let requestId = ''
    let keyBefore = ''
    const harness = new InMemoryHarness()
    // Every call asks, so the step parks; the approved call becomes a scoped,
    // single-use token signed with the install key.
    const permission = new InMemoryPermission({ policy: () => 'ask' })
    const runner: StepRunner = {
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
        await context.callTool({ name: 'shell', input: { cmd: 'ls' } })
        return {}
      },
    }

    const open = (): ReturnType<typeof openRuntime> =>
      openRuntime(dir, { secrets, harness, permission, stepRunner: runner })

    try {
      const first = await open()
      try {
        ;({ taskId } = await seedTask(first, workspace))
        requestId = await park(first, taskId)
        keyBefore = first.approvalSigningKey
        await first.approve(taskId, requestId, 'approved')
      } finally {
        await first.close()
      }

      // New process, same credential store: the key is loaded, not regenerated.
      const second = await open()
      try {
        expect(second.approvalSigningKey).toBe(keyBefore)
        // The token signed by the first process is verified and claimed here.
        expect((await second.runTask(taskId)).status).toBe('done')
        const token = second.database.get<{ consumed_at: number | null }>(
          'SELECT consumed_at FROM approval_tokens WHERE request_id = ?',
          [requestId],
        )
        expect(token?.consumed_at).not.toBeNull()
      } finally {
        await second.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('migrates a settings-table key once and deletes the row', async () => {
    const dir = makeTempDir('h1bot-key-migrate-')
    const secrets = new InMemorySecretStore()
    const legacyKey = 'legacy-settings-signing-key-0123456789'
    try {
      // Simulate an install written by a build that kept the key on disk.
      const before = await openRuntime(dir, { approvalKey: 'bootstrap-key-0123456789abcdef' })
      try {
        before.database.run(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [LEGACY_SETTING, legacyKey, 1],
        )
      } finally {
        await before.close()
      }

      const runtime = await openRuntime(dir, { secrets })
      try {
        // The old key moved into the store, so tokens signed before the upgrade verify.
        expect(runtime.approvalSigningKey).toBe(legacyKey)
        expect(await secrets.get(SECRET_NAME)).toBe(legacyKey)
        expect(
          runtime.database.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
            LEGACY_SETTING,
          ]),
        ).toBeNull()
        expect(readTree(dir)).not.toContain(legacyKey)
      } finally {
        await runtime.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('never appears in an export, a log line or an event', async () => {
    const dir = makeTempDir('h1bot-key-leak-')
    const workspace = makeWorkspace(dir)
    const secrets = new InMemorySecretStore()
    try {
      const runtime = await openRuntime(dir, { secrets, stepRunner: parkingRunner() })
      try {
        const key = runtime.approvalSigningKey
        const { taskId } = await seedTask(runtime, workspace)
        const requestId = await park(runtime, taskId)

        // An event that deliberately contains the key is still scrubbed.
        await runtime.appendEvent(taskId, 'test.echo', { text: `key is ${key}`, key })
        await runtime.approve(taskId, requestId, 'approved')
        const events = await runtime.history(taskId)

        const surfaces = {
          events: JSON.stringify(events),
          approvals: JSON.stringify(await runtime.listApprovals(taskId)),
          steps: JSON.stringify(await runtime.listSteps(taskId)),
          audit: JSON.stringify(
            runtime.database.all('SELECT * FROM audit_events WHERE task_id = ?', [taskId]),
          ),
          settings: JSON.stringify(runtime.database.all('SELECT * FROM settings')),
        }
        for (const [surface, text] of Object.entries(surfaces)) {
          expect({ surface, leaked: text.includes(key) }).toEqual({ surface, leaked: false })
        }
        // The redaction is evidence, not luck: the placeholder is really there.
        expect(surfaces.events).toContain('[redacted]')
        // Names may appear — they are what a settings screen lists, and never a value.
        expect(await secrets.list()).toEqual([SECRET_NAME])
      } finally {
        await runtime.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('the internal key name is hidden from the user-facing secret list', () => {
    expect(isInternalSecretName(SECRET_NAME)).toBe(true)
    expect(isInternalSecretName('model.deepseek.apiKey')).toBe(false)
    expect(isInternalSecretName('DEEPSEEK_API_KEY')).toBe(false)
  })

  test('without a SecretsPort the key exists only in memory and does not survive a restart', async () => {
    const dir = makeTempDir('h1bot-key-memory-')
    try {
      const first = await openRuntime(dir, { harness: new InMemoryHarness() })
      const keyBefore = first.approvalSigningKey
      await first.close()
      expect(readTree(dir)).not.toContain(keyBefore)

      const second = await openRuntime(dir, { harness: new InMemoryHarness() })
      try {
        expect(second.approvalSigningKey).not.toBe(keyBefore)
      } finally {
        await second.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('rejects an explicitly injected key that is too short', async () => {
    const dir = makeTempDir('h1bot-key-short-')
    try {
      await expect(openRuntime(dir, { approvalKey: 'too-short' })).rejects.toMatchObject({
        code: 'approval_key_too_short',
      })
    } finally {
      cleanupDir(dir)
    }
  })
})
