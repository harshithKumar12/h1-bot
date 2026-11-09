/**
 * Q6 — migration upgrade and rollback.
 *
 * The desktop database is upgraded from a real v1 file (created by the old
 * schema, not by the current code) to the current version: data survives, the
 * runner takes a verified pre-upgrade backup, and the backup can be restored to
 * roll the schema back. Tampered, reordered and future migration histories are
 * refused, and a migration whose SQL fails leaves no partial table behind.
 *
 * The control plane is forward-only too, but its rollback story is "restore the
 * database snapshot", so the API leg exercises the real Postgres runner on
 * PGlite: apply, idempotency, edited/missing/back-filled refusals, and
 * per-migration transaction rollback.
 */
import { Database } from 'bun:sqlite'
import { basename, dirname, join } from 'node:path'
import { copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { FatalError, POSTGRES_TABLES } from '../packages/contracts/src/index.js'
import { MIGRATIONS, RuntimeDatabase, migrationChecksum } from '../packages/runtime/src/index.js'
import type { Migration } from '../packages/runtime/src/index.js'
import {
  loadMigrations,
  migrationChecksum as postgresChecksum,
  runMigrations,
  type MigrationFile,
  type SqlClient,
} from '../apps/api/src/adapters/postgres/migrate.js'
import { cleanupDir, sleep, tempDir } from './support/env.js'
import { PGlite } from './support/pglite.js'

/** Fixed clock: applied_at and the backup file name become predictable. */
const FIXED_NOW = Date.UTC(2024, 0, 2, 3, 4, 5)

const V1 = MIGRATIONS[0] as Migration

function openRuntime(
  path: string,
  migrations: readonly Migration[] = MIGRATIONS,
  now: number = FIXED_NOW,
): RuntimeDatabase {
  return new RuntimeDatabase(path, migrations, { now: () => now })
}

/** The `FatalError` code a constructor throws, or a readable marker. */
function fatalCode(open: () => unknown): string {
  try {
    open()
  } catch (error) {
    if (error instanceof FatalError) return error.code
    return `not_fatal:${String(error)}`
  }
  return 'no_error'
}

function backupsFor(path: string): string[] {
  const dir = dirname(path)
  const prefix = `${basename(path)}.backup-`
  return readdirSync(dir)
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => join(dir, entry))
}

function runtimeTables(db: RuntimeDatabase): string[] {
  return db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name)
}

function userVersion(path: string): number {
  const raw = new Database(path, { readonly: true })
  try {
    return (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  } finally {
    raw.close(false)
  }
}

function withRawDatabase(path: string, sql: string): void {
  const raw = new Database(path)
  try {
    raw.exec(sql)
  } finally {
    raw.close(false)
  }
}

/**
 * A database exactly as the previous app left it: only `0001_initial` applied,
 * its bookkeeping row recorded, `user_version` at 1, with user data in it.
 */
function createV1Database(path: string): void {
  const raw = new Database(path, { create: true })
  try {
    raw.exec('PRAGMA journal_mode = WAL')
    raw.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        checksum TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      )
    `)
    raw.exec(V1.sql)
    raw
      .prepare('INSERT INTO migrations (name, checksum, applied_at) VALUES (?, ?, ?)')
      .run(V1.name, migrationChecksum(V1), FIXED_NOW)
    raw
      .prepare(
        `INSERT INTO bots (id, name, instructions, permission_level, model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('bot_qa', 'QA bot', 'be careful', 'ask', 'test-model', FIXED_NOW, FIXED_NOW)
    raw
      .prepare(
        `INSERT INTO tasks (id, bot_id, goal, state, workspace_dir, permission_level, model, todos, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'task_qa',
        'bot_qa',
        'finish the checklist',
        'done',
        'C:/qa/workspaces/task_qa',
        'ask',
        'test-model',
        JSON.stringify([{ id: 'todo_1', title: 'qa', status: 'done' }]),
        1,
        FIXED_NOW,
        FIXED_NOW,
      )
    raw
      .prepare('INSERT INTO events (id, task_id, bot_id, seq, type, ts, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('evt_1', 'task_qa', 'bot_qa', 1, 'task_done', FIXED_NOW, '{}')
    raw.exec('PRAGMA user_version = 1')
  } finally {
    raw.close(false)
  }
}

interface PgliteResult {
  readonly rows: Array<Record<string, unknown>>
  readonly affectedRows?: number
}

/**
 * `runMigrations` passes whole `.sql` files to the client, as the real `pg`
 * pool does (simple query protocol). PGlite's `query` only accepts one
 * statement, so the QA adapter routes parameterless calls through `exec`.
 */
function pgliteClient(db: PGlite): SqlClient {
  return {
    async query(text: string, values?: unknown[]) {
      if (values === undefined || values.length === 0) {
        const results = (await db.exec(text)) as unknown as PgliteResult[]
        const last = results.at(-1)
        return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? null }
      }
      const result = (await db.query(text, values)) as unknown as PgliteResult
      return { rows: result.rows, rowCount: result.affectedRows ?? null }
    },
  }
}

async function pgTables(db: PGlite): Promise<string[]> {
  const result = (await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  )) as unknown as { rows: Array<{ table_name: string }> }
  return result.rows.map((row) => row.table_name)
}

async function pgMigrationIds(db: PGlite): Promise<string[]> {
  const result = (await db.query('SELECT id FROM migrations ORDER BY id')) as unknown as {
    rows: Array<{ id: string }>
  }
  return result.rows.map((row) => row.id)
}

describe('Q6 migration upgrade and rollback', () => {
  test('upgrades a real v1 database, keeps data and takes a restorable backup', () => {
    const dir = tempDir()
    const path = join(dir, 'h1bot.db')
    createV1Database(path)
    expect(userVersion(path)).toBe(1)

    const upgraded = openRuntime(path)
    const report = upgraded.lastMigrationReport

    expect(report).not.toBeNull()
    expect(report?.fromVersion).toBe(1)
    expect(report?.toVersion).toBe(MIGRATIONS.length)
    expect(report?.applied).toEqual(MIGRATIONS.slice(1).map((migration) => migration.name))
    expect(report?.backupPath).not.toBeNull()
    expect(existsSync(report?.backupPath ?? '')).toBe(true)
    expect(basename(report?.backupPath ?? '')).toContain('.backup-pre-v2-')

    // The backup is a valid pre-upgrade database, not just a copy of the file.
    const backupPath = report?.backupPath ?? ''
    expect(userVersion(backupPath)).toBe(1)
    const backup = new Database(backupPath, { readonly: true })
    try {
      expect((backup.prepare('SELECT COUNT(*) AS count FROM migrations').get() as { count: number }).count).toBe(1)
      expect((backup.prepare("SELECT name FROM sqlite_master WHERE name = 'automation_workflows'").get() as unknown)).toBeNull()
    } finally {
      backup.close(false)
    }

    const verify = upgraded.verify()
    expect(verify.ok).toBe(true)
    expect(verify.integrity).toBe('ok')
    expect(verify.version).toBe(MIGRATIONS.length)
    expect(verify.problems).toEqual([])
    expect(verify.tables).toContain('automation_workflows')
    expect(verify.tables).toContain('automation_trigger_ledger')
    expect(upgraded.appliedMigrations().map((migration) => migration.name)).toEqual(
      MIGRATIONS.map((migration) => migration.name),
    )

    // User data survives the upgrade untouched.
    const bot = upgraded.get<{ name: string; permission_level: string }>(
      'SELECT name, permission_level FROM bots WHERE id = ?',
      ['bot_qa'],
    )
    expect(bot).toEqual({ name: 'QA bot', permission_level: 'ask' })
    const task = upgraded.get<{ state: string; todos: string; attempts: number }>(
      'SELECT state, todos, attempts FROM tasks WHERE id = ?',
      ['task_qa'],
    )
    expect(task?.state).toBe('done')
    expect(task?.attempts).toBe(1)
    expect(JSON.parse(task?.todos ?? '[]')).toEqual([{ id: 'todo_1', title: 'qa', status: 'done' }])
    expect(upgraded.get<{ count: number }>('SELECT COUNT(*) AS count FROM events')?.count).toBe(1)

    // 0002's indexes ran and did not duplicate rows.
    const indexes = upgraded
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .map((row) => row.name)
    expect(indexes).toContain('tasks_bot_state_idx')
    expect(indexes).toContain('tasks_state_updated_idx')
    expect(upgraded.get<{ count: number }>('SELECT COUNT(*) AS count FROM tasks')?.count).toBe(1)

    upgraded.close()

    // A third boot is a no-op: nothing pending, no extra backup.
    const current = openRuntime(path)
    expect(current.lastMigrationReport?.applied).toEqual([])
    expect(current.lastMigrationReport?.backupPath).toBeNull()
    expect(current.lastMigrationReport?.fromVersion).toBe(MIGRATIONS.length)
    expect(current.lastMigrationReport?.toVersion).toBe(MIGRATIONS.length)
    expect(backupsFor(path).length).toBe(1)
    expect(current.verify().ok).toBe(true)
    current.close()

    cleanupDir(dir)
  })

  test('restoring the pre-upgrade backup rolls the schema back to v1', async () => {
    const dir = tempDir()
    const path = join(dir, 'h1bot.db')
    createV1Database(path)

    const upgraded = openRuntime(path)
    const backupPath = upgraded.lastMigrationReport?.backupPath ?? ''
    expect(existsSync(backupPath)).toBe(true)

    // Work done after the upgrade is what a rollback must undo.
    upgraded.run(
      'INSERT INTO bots (id, name, permission_level, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['bot_after', 'After upgrade', 'auto', 'test-model', FIXED_NOW, FIXED_NOW],
    )
    expect(runtimeTables(upgraded)).toContain('automation_memory')
    upgraded.close()

    // Restore = put the snapshot back where the app opens its database.
    await copyOver(backupPath, path)
    expect(userVersion(path)).toBe(1)

    const restored = new Database(path, { readonly: true })
    try {
      expect(
        (restored.prepare("SELECT name FROM sqlite_master WHERE name = 'automation_memory'").get() as unknown) ??
          null,
      ).toBeNull()
      expect((restored.prepare('SELECT COUNT(*) AS count FROM bots').get() as { count: number }).count).toBe(1)
    } finally {
      restored.close(false)
    }

    // Starting the current app on the restored snapshot re-applies the upgrade.
    // The later clock models a restart and keeps the new backup name distinct.
    const reupgraded = openRuntime(path, MIGRATIONS, FIXED_NOW + 60_000)
    expect(reupgraded.lastMigrationReport?.fromVersion).toBe(1)
    expect(reupgraded.lastMigrationReport?.applied).toEqual(MIGRATIONS.slice(1).map((migration) => migration.name))
    expect(reupgraded.verify().ok).toBe(true)
    expect(reupgraded.get<{ name: string }>('SELECT name FROM bots WHERE id = ?', ['bot_qa'])?.name).toBe('QA bot')
    expect(reupgraded.get<{ count: number }>("SELECT COUNT(*) AS count FROM bots WHERE id = 'bot_after'")?.count).toBe(0)
    reupgraded.close()

    cleanupDir(dir)
  })

  test('refuses edited, reordered, future and damaged databases', () => {
    const dir = tempDir()

    const edited = join(dir, 'edited.db')
    openRuntime(edited).close()
    withRawDatabase(edited, "UPDATE migrations SET checksum = 'tampered' WHERE name = '0001_initial'")
    expect(fatalCode(() => openRuntime(edited))).toBe('migration_checksum_mismatch')

    const reordered = join(dir, 'reordered.db')
    openRuntime(reordered).close()
    withRawDatabase(reordered, "DELETE FROM migrations WHERE name = '0002_task_progress_index'")
    expect(fatalCode(() => openRuntime(reordered))).toBe('migration_mismatch')

    const future = join(dir, 'future.db')
    openRuntime(future).close()
    withRawDatabase(
      future,
      "INSERT INTO migrations (name, checksum, applied_at) VALUES ('0004_from_the_future', 'abc', 1); PRAGMA user_version = 4",
    )
    expect(fatalCode(() => openRuntime(future))).toBe('migration_ahead')

    const damaged = join(dir, 'damaged.db')
    openRuntime(damaged).close()
    withRawDatabase(damaged, 'DROP TABLE automation_memory')
    expect(fatalCode(() => openRuntime(damaged))).toBe('database_verify_failed')

    cleanupDir(dir)
  })

  test('a migration whose SQL fails rolls back and leaves the database upgradeable', () => {
    const dir = tempDir()
    const path = join(dir, 'h1bot.db')
    createV1Database(path)

    const broken: Migration = {
      name: '0002_task_progress_index',
      sql: `
        CREATE TABLE qa_should_vanish (id TEXT);
        INSERT INTO qa_missing_table VALUES (1);
      `,
    }

    expect(() => openRuntime(path, [V1, broken])).toThrow()
    // The backup was still taken before the attempt.
    expect(backupsFor(path).length).toBe(1)

    // No partial DDL and no bookkeeping row survived the failed transaction.
    const raw = new Database(path, { readonly: true })
    try {
      expect(
        (raw.prepare("SELECT name FROM sqlite_master WHERE name = 'qa_should_vanish'").get() as unknown) ?? null,
      ).toBeNull()
      expect((raw.prepare('SELECT COUNT(*) AS count FROM migrations').get() as { count: number }).count).toBe(1)
      expect((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1)
      expect((raw.prepare("SELECT name FROM bots WHERE id = 'bot_qa'").get() as { name: string }).name).toBe('QA bot')
    } finally {
      raw.close(false)
    }

    // The next launch upgrades normally.
    const recovered = openRuntime(path, MIGRATIONS, FIXED_NOW + 60_000)
    expect(recovered.lastMigrationReport?.applied).toEqual(MIGRATIONS.slice(1).map((migration) => migration.name))
    expect(recovered.verify().ok).toBe(true)
    expect(runtimeTables(recovered)).not.toContain('qa_should_vanish')
    expect(recovered.get<{ name: string }>('SELECT name FROM bots WHERE id = ?', ['bot_qa'])?.name).toBe('QA bot')
    recovered.close()

    cleanupDir(dir)
  })
})

describe('Q6 API migrations (Postgres on PGlite)', () => {
  test('applies every migration once against a real database', async () => {
    const db = new PGlite()
    const client = pgliteClient(db)
    const files = loadMigrations()

    expect(files.map((file) => file.id)).toEqual([
      '001_init.sql',
      '002_account_profile_name.sql',
      '003_pairing_codes.sql',
    ])
    expect(await runMigrations(client, files, FIXED_NOW)).toEqual(files.map((file) => file.id))
    expect(await runMigrations(client, files, FIXED_NOW + 1)).toEqual([])

    const tables = await pgTables(db)
    for (const table of POSTGRES_TABLES) expect(tables).toContain(table)

    const rows = (await db.query('SELECT id, checksum FROM migrations ORDER BY id')) as unknown as {
      rows: Array<{ id: string; checksum: string }>
    }
    expect(rows.rows.map((row) => row.id)).toEqual(files.map((file) => file.id))
    for (let index = 0; index < files.length; index += 1) {
      expect(rows.rows[index]?.checksum).toBe(postgresChecksum(files[index]?.sql ?? ''))
    }

    await db.close()
  })

  test('refuses edited, missing and back-filled migration histories', async () => {
    const db = new PGlite()
    const client = pgliteClient(db)
    const files = loadMigrations()
    await runMigrations(client, files, FIXED_NOW)

    await db.query("UPDATE migrations SET checksum = 'tampered' WHERE id = '001_init.sql'")
    await expect(runMigrations(client, files)).rejects.toThrow(/modified; migrations are forward-only/)
    await db.query('UPDATE migrations SET checksum = $1 WHERE id = $2', [
      postgresChecksum(files[0]?.sql ?? ''),
      '001_init.sql',
    ])

    await db.query("INSERT INTO migrations (id, checksum, applied_at) VALUES ('000_gone.sql', 'abc', 1)")
    await expect(runMigrations(client, files)).rejects.toThrow(/missing from disk/)
    await db.query("DELETE FROM migrations WHERE id = '000_gone.sql'")

    await db.query("DELETE FROM migrations WHERE id = '002_account_profile_name.sql'")
    await expect(runMigrations(client, files)).rejects.toThrow(/would be applied after/)
    await db.query('INSERT INTO migrations (id, checksum, applied_at) VALUES ($1, $2, $3)', [
      '002_account_profile_name.sql',
      postgresChecksum(files[1]?.sql ?? ''),
      FIXED_NOW,
    ])

    // The refusals changed nothing: the history is still complete and current.
    expect(await runMigrations(client, files)).toEqual([])
    expect(await pgMigrationIds(db)).toEqual(files.map((file) => file.id))

    await db.close()
  })

  test('a failing migration rolls back its DDL and bookkeeping row', async () => {
    const db = new PGlite()
    const client = pgliteClient(db)
    const files = loadMigrations()
    await runMigrations(client, files, FIXED_NOW)

    const broken: MigrationFile = {
      id: '004_broken.sql',
      sql: `
        CREATE TABLE qa_should_vanish (id int);
        INSERT INTO qa_missing_table VALUES (1);
      `,
    }
    await expect(runMigrations(client, [...files, broken])).rejects.toThrow()

    expect(await pgTables(db)).not.toContain('qa_should_vanish')
    expect(await pgMigrationIds(db)).toEqual(files.map((file) => file.id))

    // Still usable, and a later good migration still applies.
    const good: MigrationFile = { id: '004_good.sql', sql: 'CREATE TABLE qa_after_failure (id int)' }
    expect(await runMigrations(client, [...files, good])).toEqual(['004_good.sql'])
    expect(await pgTables(db)).toContain('qa_after_failure')

    await db.close()
  })
})

/** Copy a snapshot over the live database, dropping any stale WAL sidecars. */
async function copyOver(source: string, target: string): Promise<void> {
  for (const sidecar of [`${target}-wal`, `${target}-shm`]) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        rmSync(sidecar, { force: true })
        break
      } catch (error) {
        // Windows releases Bun's SQLite handle roughly a second after close().
        if (attempt >= 60) throw error
        await sleep(50)
      }
    }
  }
  copyFileSync(source, target)
}
