import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import {
  MemoryError,
  type StepRunner,
} from '../src/index.js'
import { fixture, seedTask, TEST_MODEL, todos } from './helpers.js'

const MEMORY_ON = { features: { memory: true } } as const

describe('per-bot memory (M1/FB8)', () => {
  test('the flag is off by default: every read is empty and every write refuses', async () => {
    const h = await fixture()
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      expect(h.runtime.memory.isEnabled()).toBe(false)
      expect(await h.runtime.memory.recall()).toEqual([])
      expect(h.runtime.memory.list(botId)).toEqual([])
      expect(h.runtime.memory.contextFor(botId, 'anything')).toBe('')
      await expect(
        h.runtime.memory.remember({ scope: 'bot', scopeId: botId, key: 'tone', value: 'brief' }),
      ).rejects.toMatchObject({ code: 'memory_disabled' })
    } finally {
      await h.close()
    }
  })

  test('a bot must opt in before it can write or read', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      expect(memory.isEnabled()).toBe(true)
      expect(memory.isBotEnabled(botId)).toBe(false)
      await expect(
        memory.remember({ scope: 'bot', scopeId: botId, key: 'tone', value: 'brief' }),
      ).rejects.toMatchObject({ code: 'memory_bot_disabled' })

      memory.setBotEnabled(botId, true)
      expect(memory.isBotEnabled(botId)).toBe(true)
      const entry = await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: 'tone',
        value: 'brief',
        tags: ['preference'],
      })
      expect(entry.scopeId).toBe(botId)
      expect(memory.list(botId)).toHaveLength(1)

      memory.setBotEnabled(botId, false)
      expect(memory.isBotEnabled(botId)).toBe(false)
    } finally {
      await h.close()
    }
  })

  test('remember upserts on the scope/key pair and keeps the id', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)
      const first = await memory.remember({ scope: 'bot', scopeId: botId, key: 'tone', value: 'brief' })
      const second = await memory.remember({ scope: 'bot', scopeId: botId, key: 'tone', value: 'warm' })
      expect(second.id).toBe(first.id)
      expect(memory.list(botId)).toHaveLength(1)
      expect(memory.get(first.id)?.value).toBe('warm')
    } finally {
      await h.close()
    }
  })

  test('expired entries drop out of recall and search but stay visible to the owner', async () => {
    let clock = 1_000_000
    const h = await fixture({ ...MEMORY_ON, now: () => clock })
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)
      await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: 'ephemeral',
        value: 'short lived',
        ttlMs: 1_000,
      })
      expect(await memory.recall({ scope: 'bot', scopeId: botId })).toHaveLength(1)
      clock += 2_000
      expect(await memory.recall({ scope: 'bot', scopeId: botId })).toEqual([])
      expect(memory.search(botId, { text: 'short' })).toEqual([])
      expect(memory.list(botId)).toHaveLength(1)
      expect(await memory.recall({ scope: 'bot', scopeId: botId, includeExpired: true })).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test('full-text search finds words in the key, value and tags without trusting FTS syntax', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)
      await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: 'deploy-target',
        value: { region: 'eu-west-1', note: 'staging cluster' },
        tags: ['ops'],
      })
      await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: 'tone',
        value: 'brief and warm',
        tags: ['preference'],
      })

      expect(memory.search(botId, { text: 'staging' })).toHaveLength(1)
      expect(memory.search(botId, { text: 'ops' })).toHaveLength(1)
      expect(memory.search(botId, { text: 'tone' })).toHaveLength(1)
      expect(memory.search(botId, { text: 'nothing-here' })).toEqual([])
      // A query that looks like FTS syntax is treated as data, not an operator.
      expect(() => memory.search(botId, { text: '"staging" OR *' })).not.toThrow()
    } finally {
      await h.close()
    }
  })

  test('values and keys are redacted before they are stored', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)
      h.runtime.rememberSecret('TEST_SECRET', 'verysecretvalue12345')
      const entry = await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: 'note verysecretvalue12345',
        value: { note: 'the value verysecretvalue12345 must not survive' },
      })
      const stored = JSON.stringify(entry)
      expect(stored).not.toContain('verysecretvalue12345')
      expect(stored).toContain('[redacted]')
    } finally {
      await h.close()
    }
  })

  test('a secret-shaped value never appears in the stored row, an FTS result or an export', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)

      // One registered secret plus two strings that only a Redactor pattern
      // knows: an OpenAI-shaped key and an AWS access key id.
      const registered = 'verysecretvalue12345'
      const openai = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX'
      const aws = 'AKIAIOSFODNN7EXAMPLE'
      const secrets = [registered, openai, aws]
      h.runtime.rememberSecret('MEMORY_SECRET', registered)

      const entry = await memory.remember({
        scope: 'bot',
        scopeId: botId,
        key: `deploy ${registered}`,
        value: { note: `tokens ${registered} ${openai} ${aws}`, nested: [openai, aws] },
        tags: [`ops-${aws}`],
      })

      // 1. The row SQLite actually holds, read through a second connection.
      const raw = new Database(join(h.dir, 'runtime.db'), { readonly: true })
      try {
        const row = raw
          .query('SELECT key, value, tags FROM memory_entries WHERE id = ?')
          .get(entry.id)
        const rowText = JSON.stringify(row)
        for (const secret of secrets) expect(rowText).not.toContain(secret)
        expect(rowText).toContain('[redacted')

        // 2. An FTS5 query result. The index is external-content, so a match
        // returns the same redacted columns the search path reads.
        const hits = raw
          .query('SELECT key, value, tags FROM memory_entries_fts WHERE memory_entries_fts MATCH ?')
          .all('deploy')
        expect(hits).toHaveLength(1)
        const hitText = JSON.stringify(hits)
        for (const secret of secrets) expect(hitText).not.toContain(secret)
      } finally {
        raw.close()
      }

      // 3. The service's own search and export surfaces.
      for (const secret of secrets) expect(memory.search(botId, { text: secret })).toEqual([])
      const exported = JSON.stringify(memory.exportBot(botId))
      for (const secret of secrets) expect(exported).not.toContain(secret)
    } finally {
      await h.close()
    }
  })

  test('the entry and scope budgets are enforced on write and edit', async () => {
    const h = await fixture({ ...MEMORY_ON, memory: { budgetBytes: 1024, maxEntryBytes: 300 } })
    try {
      const { botId } = await seedTask(h.runtime, h.workspace)
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)

      await expect(
        memory.remember({ scope: 'bot', scopeId: botId, key: 'huge', value: 'x'.repeat(1_000) }),
      ).rejects.toMatchObject({ code: 'memory_entry_too_large' })

      let written = 0
      let failure: unknown
      for (let index = 0; index < 20; index += 1) {
        try {
          await memory.remember({
            scope: 'bot',
            scopeId: botId,
            key: `note-${index}`,
            value: 'y'.repeat(150),
          })
          written += 1
        } catch (error) {
          failure = error
          break
        }
      }
      expect(written).toBeGreaterThan(0)
      expect(failure).toBeInstanceOf(MemoryError)
      expect((failure as MemoryError).code).toBe('memory_budget_exceeded')
    } finally {
      await h.close()
    }
  })

  test('a successful run captures a summary and a proposed workflow, which stays out of context until confirmed', async () => {
    const contexts: (string | undefined)[] = []
    const runner: StepRunner = {
      async run(context) {
        contexts.push(context.instructions)
        return {}
      },
    }
    const h = await fixture({ ...MEMORY_ON, stepRunner: runner })
    try {
      const { botId, taskId } = await seedTask(h.runtime, h.workspace, {
        todos: todos('read the report', 'write the summary'),
      })
      h.runtime.memory.setBotEnabled(botId, true)

      expect((await h.runtime.runTask(taskId)).status).toBe('done')
      const captured = h.runtime.memory.list(botId)
      const summary = captured.find((entry) => entry.kind === 'summary')
      const workflow = captured.find((entry) => entry.kind === 'workflow')
      expect(summary).toBeDefined()
      expect(workflow?.status).toBe('proposed')
      expect(h.runtime.memory.listWorkflows(botId, 'proposed')).toHaveLength(1)

      // Only the confirmed form may reach a prompt; a proposal is the user's call.
      expect(h.runtime.memory.contextFor(botId, 'report')).not.toContain('workflow:')
      const confirmed = h.runtime.memory.confirmWorkflow(botId, workflow!.id)
      expect(confirmed.status).toBe('confirmed')
      expect(h.runtime.memory.contextFor(botId, 'report')).toContain('<memory>')
      expect(h.runtime.memory.contextFor(botId, 'report')).toContain('workflow:')

      const second = await h.runtime.createTask(
        {
          botId,
          goal: 'a second report',
          workspaceDir: h.workspace,
          permissionLevel: 'workspace_write',
          model: TEST_MODEL,
        },
        { todos: todos('read the report') },
      )
      await h.runtime.runTask(second.id)
      expect(contexts.some((text) => text?.includes('<memory>'))).toBe(true)

      const dismissed = h.runtime.memory.dismissWorkflow(botId, workflow!.id)
      expect(dismissed.status).toBe('dismissed')
      expect(h.runtime.memory.contextFor(botId, 'report')).not.toContain('workflow:')
    } finally {
      await h.close()
    }
  })

  test('nothing is captured for a bot that has not opted in', async () => {
    const runner: StepRunner = {
      async run() {
        return {}
      },
    }
    const h = await fixture({ ...MEMORY_ON, stepRunner: runner })
    try {
      const { botId, taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('one step') })
      expect((await h.runtime.runTask(taskId)).status).toBe('done')
      expect(h.runtime.memory.list(botId)).toEqual([])
    } finally {
      await h.close()
    }
  })

  test('the user can edit, export and forget everything a bot owns', async () => {
    const h = await fixture(MEMORY_ON)
    try {
      const { botId, taskId } = await seedTask(h.runtime, h.workspace, { todos: todos('one step') })
      const memory = h.runtime.memory
      memory.setBotEnabled(botId, true)
      const entry = await memory.remember({ scope: 'bot', scopeId: botId, key: 'tone', value: 'brief' })
      await memory.remember({ scope: 'task', scopeId: taskId, key: 'scratch', value: 'temporary' })

      const edited = memory.update(entry.id, { value: 'warm', tags: ['preference'] })
      expect(edited.value).toBe('warm')

      const exported = memory.exportBot(botId)
      expect(exported.version).toBe(1)
      expect(exported.botId).toBe(botId)
      expect(exported.entries.map((item) => item.key).toSorted()).toEqual(['scratch', 'tone'])

      expect(memory.forgetBot(botId)).toBe(2)
      expect(memory.list(botId)).toEqual([])
      expect(await memory.recall({ scope: 'task', scopeId: taskId })).toEqual([])
    } finally {
      await h.close()
    }
  })
})
