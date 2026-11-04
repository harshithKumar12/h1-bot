import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Forward-only Postgres migrations (A8).
 *
 * Rules:
 * - migrations are `NNN_name.sql`, applied in id order, never edited after use;
 * - an applied checksum that no longer matches the file is a hard error;
 * - a new file that sorts before an applied one is refused (no back-filling);
 * - each migration runs in its own transaction together with its bookkeeping row.
 */
export interface MigrationFile {
  readonly id: string
  readonly sql: string
}

export interface AppliedMigration {
  readonly id: string
  readonly checksum: string
}

export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>
}

const FILE_PATTERN = /^\d{3}_[a-z0-9_]+\.sql$/

export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex')
}

function migrationsDirectory(): string {
  return fileURLToPath(new URL('./migrations/', import.meta.url))
}

export function loadMigrations(directory: string = migrationsDirectory()): MigrationFile[] {
  const names = readdirSync(directory).filter((name) => name.endsWith('.sql'))
  const files: MigrationFile[] = []
  for (const name of names) {
    if (!FILE_PATTERN.test(name)) {
      throw new Error(`Migration file must match NNN_name.sql: ${name}`)
    }
    files.push({ id: name, sql: readFileSync(`${directory}${name}`, 'utf8') })
  }
  return files.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function sortById(files: readonly MigrationFile[]): MigrationFile[] {
  return files.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** Returns pending migrations in order, or throws when history is inconsistent. */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationFile[] {
  const ordered = sortById(files)
  const byId = new Map<string, MigrationFile>()
  for (const file of ordered) {
    if (byId.has(file.id)) throw new Error(`Duplicate migration id: ${file.id}`)
    byId.set(file.id, file)
  }

  for (const record of applied) {
    const file = byId.get(record.id)
    if (file === undefined) {
      throw new Error(`Applied migration ${record.id} is missing from disk; history must be preserved`)
    }
    if (migrationChecksum(file.sql) !== record.checksum) {
      throw new Error(`Applied migration ${record.id} was modified; migrations are forward-only`)
    }
  }

  const appliedIds = new Set(applied.map((record) => record.id))
  const pending = ordered.filter((file) => !appliedIds.has(file.id))
  const lastApplied = [...appliedIds].toSorted().at(-1)
  if (lastApplied !== undefined) {
    for (const file of pending) {
      if (file.id < lastApplied) {
        throw new Error(`Migration ${file.id} would be applied after ${lastApplied}; migrations are forward-only`)
      }
    }
  }
  return pending
}

export async function runMigrations(
  client: SqlClient,
  files: readonly MigrationFile[],
  at: number = Date.now(),
): Promise<string[]> {
  await client.query(
    'CREATE TABLE IF NOT EXISTS migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)',
  )
  const { rows } = await client.query('SELECT id, checksum FROM migrations ORDER BY id')
  const applied: AppliedMigration[] = rows.map((row) => ({
    id: String(row.id),
    checksum: String(row.checksum),
  }))

  const pending = planMigrations(files, applied)
  for (const migration of pending) {
    await client.query('BEGIN')
    try {
      await client.query(migration.sql)
      await client.query('INSERT INTO migrations (id, checksum, applied_at) VALUES ($1, $2, $3)', [
        migration.id,
        migrationChecksum(migration.sql),
        at,
      ])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    }
  }
  return pending.map((migration) => migration.id)
}
