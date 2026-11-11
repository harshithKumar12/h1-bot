import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { ProgressArtifact } from '@h1bot/contracts'
import { MIGRATIONS, RuntimeDatabase } from '../src/index.js'
import { SqliteProgressStore } from '../src/audit/sqlite-progress.js'

interface StoreFixture {
  readonly dir: string
  readonly dbPath: string
  readonly db: RuntimeDatabase
  readonly store: SqliteProgressStore
  close(): void
}

function makeStore(): StoreFixture {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-progress-'))
  const dbPath = join(dir, 'progress.db')
  const db = new RuntimeDatabase(dbPath, MIGRATIONS, { backup: false })
  return {
    dir,
    dbPath,
    db,
    store: new SqliteProgressStore(db),
    close() {
      try {
        db.close()
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
      }
    },
  }
}

function artifact(overrides: Partial<ProgressArtifact> = {}): ProgressArtifact {
  return {
    runId: 'run_1',
    taskId: 'task_1',
    plan: ['read the notes', 'write the summary'],
    openTodos: ['read the notes'],
    doneTodos: [],
    updatedAt: 1_700_000_000_000,
    version: 1,
    ...overrides,
  }
}

describe('SqliteProgressStore', () => {
  test('writes and reads the artifact back', async () => {
    const h = makeStore()
    try {
      const written = artifact({ summary: 'halfway' })
      await expect(h.store.write(written)).resolves.toEqual({ ok: true, artifact: written })
      await expect(h.store.read('run_1')).resolves.toEqual(written)
      await expect(h.store.read('run_missing')).resolves.toBeNull()
    } finally {
      h.close()
    }
  })

  test('refuses a stale or equal version without throwing', async () => {
    const h = makeStore()
    try {
      const v2 = artifact({ version: 2, openTodos: ['write the summary'], doneTodos: ['read the notes'] })
      await expect(h.store.write(v2)).resolves.toEqual({ ok: true, artifact: v2 })

      const stale = artifact({ version: 1, summary: 'older writer' })
      const staleResult = await h.store.write(stale)
      expect(staleResult).toMatchObject({ ok: false, reason: 'stale' })
      expect(staleResult).toMatchObject({ stored: { version: 2, doneTodos: ['read the notes'] } })
      await expect(h.store.read('run_1')).resolves.toEqual(v2)

      const equal = artifact({ version: 2, summary: 'same version, different data' })
      await expect(h.store.write(equal)).resolves.toMatchObject({ ok: false, reason: 'stale' })
      await expect(h.store.read('run_1')).resolves.toEqual(v2)
    } finally {
      h.close()
    }
  })

  test('a corrupt row reads as null instead of throwing', async () => {
    const h = makeStore()
    try {
      h.db.run(
        'INSERT INTO progress_artifacts (run_id, task_id, version, data, updated_at) VALUES (?, ?, ?, ?, ?)',
        ['run_corrupt', 'task_1', 1, '{not valid json', 1],
      )
      h.db.run(
        'INSERT INTO progress_artifacts (run_id, task_id, version, data, updated_at) VALUES (?, ?, ?, ?, ?)',
        ['run_shape', 'task_1', 1, '{"plan": "not a list"}', 1],
      )
      await expect(h.store.read('run_corrupt')).resolves.toBeNull()
      await expect(h.store.read('run_shape')).resolves.toBeNull()
    } finally {
      h.close()
    }
  })

  test('a newer version persists across a new store instance', async () => {
    const h = makeStore()
    try {
      await h.store.write(artifact({ version: 1 }))
      h.db.close()

      const reopenedDb = new RuntimeDatabase(h.dbPath, MIGRATIONS, { backup: false })
      const reopened = new SqliteProgressStore(reopenedDb)
      try {
        const stored = await reopened.read('run_1')
        expect(stored?.version).toBe(1)

        const bumped = artifact({ version: 2, openTodos: [], doneTodos: ['read the notes'] })
        await expect(reopened.write(bumped)).resolves.toEqual({ ok: true, artifact: bumped })
        await expect(reopened.read('run_1')).resolves.toEqual(bumped)

        // The old store's handle is closed above, so a fresh competing write is
        // the only way this test can observe a stale result: v1 from a new handle.
        const secondDb = new RuntimeDatabase(h.dbPath, MIGRATIONS, { backup: false })
        try {
          const secondStore = new SqliteProgressStore(secondDb)
          await expect(secondStore.write(artifact({ version: 1 }))).resolves.toMatchObject({
            ok: false,
            reason: 'stale',
          })
        } finally {
          secondDb.close()
        }
      } finally {
        reopenedDb.close()
      }
    } finally {
      try {
        rmSync(h.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
      }
    }
  })
})
