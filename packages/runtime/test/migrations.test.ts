import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { FatalError } from '@h1bot/contracts'
import { MIGRATIONS, RuntimeDatabase } from '../src/index.js'
import { cleanupDir, fixture, makeTempDir, makeWorkspace, openRuntime } from './helpers.js'

describe('R14 database migration safety', () => {
  test('a fresh database is migrated forward and verified', async () => {
    const h = await fixture()
    try {
      const report = h.runtime.verify()
      expect(report.ok).toBe(true)
      expect(report.integrity).toBe('ok')
      expect(report.problems).toEqual([])
      expect(report.tables).toEqual(
        expect.arrayContaining(['bots', 'tasks', 'steps', 'checkpoints', 'events', 'approvals', 'settings', 'migrations']),
      )
      expect(h.runtime.appliedMigrations()).toEqual(MIGRATIONS.map((migration) => migration.name))
    } finally {
      await h.close()
    }
  })

  test('an upgrade backs up first, keeps data and is verified', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'runtime.db')
    const workspace = makeWorkspace(dir)
    try {
      const current = await openRuntime(dir)
      const bot = await current.createBot({ name: 'kept', model: { provider: 'deepseek', model: 'x' } })
      await current.createTask({
        botId: bot.id,
        goal: 'kept task',
        workspaceDir: workspace,
        permissionLevel: 'workspace_write',
        model: { provider: 'deepseek', model: 'x' },
      })
      await current.close()

      // Roll the file back to a pre-0003 database: drop the automation tables and
      // forget the migrations, so reopening has real work to upgrade.
      const raw = new Database(dbPath)
      try {
        for (const table of [
          'automation_workflows',
          'automation_triggers',
          'automation_agents',
          'automation_memory',
          'automation_trigger_ledger',
          'automation_templates',
        ]) {
          raw.exec(`DROP TABLE ${table}`)
        }
        raw.exec("DELETE FROM migrations WHERE name IN ('0003_automation_tables', '0004_automation_templates')")
        raw.exec('PRAGMA user_version = 2')
      } finally {
        raw.close()
      }

      const upgraded = await openRuntime(dir)
      try {
        expect(upgraded.appliedMigrations()).toEqual(MIGRATIONS.map((migration) => migration.name))
        expect(upgraded.lastBackupPath).not.toBeNull()
        expect(existsSync(upgraded.lastBackupPath!)).toBe(true)
        expect(await upgraded.listBots()).toHaveLength(1)
        expect(await upgraded.listTasks()).toHaveLength(1)
        expect(upgraded.verify().ok).toBe(true)

        const backup = new Database(upgraded.lastBackupPath!)
        try {
          const row = backup.prepare('SELECT COUNT(*) AS count FROM bots').get() as { count: number }
          expect(row.count).toBe(1)
        } finally {
          backup.close()
        }
      } finally {
        await upgraded.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })

  test('a newer database is refused (forward-only)', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'runtime.db')
    try {
      const runtime = await openRuntime(dir)
      await runtime.close()

      const raw = new Database(dbPath)
      raw.prepare('INSERT INTO migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(
        99,
        '9999_from_the_future',
        'future',
        Date.now(),
      )
      raw.close()

      await expect(openRuntime(dir)).rejects.toBeInstanceOf(FatalError)
      await expect(openRuntime(dir)).rejects.toMatchObject({ code: 'migration_ahead' })
    } finally {
      cleanupDir(dir)
    }
  })

  test('a modified migration checksum is refused', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'runtime.db')
    try {
      const runtime = await openRuntime(dir)
      await runtime.close()

      const raw = new Database(dbPath)
      raw.prepare('UPDATE migrations SET checksum = ? WHERE name = ?').run('tampered', MIGRATIONS[0]!.name)
      raw.close()

      await expect(openRuntime(dir)).rejects.toMatchObject({ code: 'migration_checksum_mismatch' })
    } finally {
      cleanupDir(dir)
    }
  })

  test('verify catches a missing required table', async () => {
    const dir = makeTempDir()
    try {
      const database = new RuntimeDatabase(join(dir, 'runtime.db'), MIGRATIONS)
      try {
        database.exec('DROP TABLE events')
        const report = database.verify()
        expect(report.ok).toBe(false)
        expect(report.problems.some((problem) => problem.includes('missing table: events'))).toBe(true)
      } finally {
        database.close()
      }
    } finally {
      cleanupDir(dir)
    }
  })
})
