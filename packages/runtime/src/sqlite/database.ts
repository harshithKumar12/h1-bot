import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Database } from 'bun:sqlite'
import { FatalError, SQLITE_TABLES } from '@h1bot/contracts'
import type { Migration } from '../migrations.js'

export type SqlValue = string | number | null | Uint8Array

interface AppliedMigrationRow {
  readonly name: string
  readonly checksum: string
}

export interface MigrationRecord {
  readonly name: string
  readonly checksum: string
  readonly appliedAt: number
}

export interface VerifyReport {
  readonly ok: boolean
  readonly integrity: string
  readonly tables: readonly string[]
  readonly version: number
  readonly problems: readonly string[]
}

export interface MigrationReport {
  readonly applied: readonly string[]
  readonly backupPath: string | null
  readonly fromVersion: number
  readonly toVersion: number
}

export function migrationChecksum(migration: Migration): string {
  return createHash('sha256').update(`${migration.name}\n${migration.sql}`).digest('hex')
}

function quotePathForSql(path: string): string {
  return path.replace(/'/g, "''")
}

/**
 * Thin, synchronous wrapper around Bun's SQLite driver. Owns forward-only
 * migrations, pre-migration backups and verification (R14).
 */
export class RuntimeDatabase {
  readonly path: string
  readonly migrations: readonly Migration[]
  private readonly db: Database
  private readonly backupEnabled: boolean
  private readonly now: () => number
  private lastBackupPath: string | null = null
  lastMigrationReport: MigrationReport | null = null

  constructor(path: string, migrations: readonly Migration[], options: { backup?: boolean; now?: () => number } = {}) {
    this.path = path
    this.migrations = migrations
    this.backupEnabled = options.backup ?? true
    this.now = options.now ?? Date.now

    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path, { create: true })
    try {
      this.db.exec('PRAGMA journal_mode = WAL')
      this.db.exec('PRAGMA synchronous = FULL')
      this.db.exec('PRAGMA foreign_keys = ON')
      this.db.exec('PRAGMA busy_timeout = 5000')
      this.migrate()
      this.assertHealthy()
    } catch (error) {
      this.db.close(false)
      throw error
    }
  }

  get raw(): Database {
    return this.db
  }

  exec(sql: string): void {
    this.db.exec(sql)
  }

  run(sql: string, params: readonly SqlValue[] = []): number {
    return this.db.prepare(sql).run(...params).changes
  }

  get<T>(sql: string, params: readonly SqlValue[] = []): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined
  }

  all<T>(sql: string, params: readonly SqlValue[] = []): T[] {
    return this.db.prepare(sql).all(...params) as T[]
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // The transaction may already be rolled back by SQLite on a fatal error.
      }
      throw error
    }
  }

  appliedMigrations(): MigrationRecord[] {
    const rows = this.all<{ name: string; checksum: string; applied_at: number }>(
      'SELECT name, checksum, applied_at FROM migrations ORDER BY id ASC',
    )
    return rows.map((row) => ({ name: row.name, checksum: row.checksum, appliedAt: row.applied_at }))
  }

  /** Consistent copy of the database. Returns null for in-memory databases. */
  backup(label: string): string | null {
    if (this.path === ':memory:') return null
    const safeLabel = label.replace(/[^a-zA-Z0-9._-]+/g, '-')
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const target = `${this.path}.backup-${safeLabel}-${stamp}.sqlite`
    mkdirSync(dirname(target), { recursive: true })
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    this.db.exec(`VACUUM INTO '${quotePathForSql(target)}'`)
    this.lastBackupPath = target
    return target
  }

  get lastBackup(): string | null {
    return this.lastBackupPath
  }

  verify(): VerifyReport {
    const problems: string[] = []

    const integrityRow = this.get<{ integrity_check: string }>('PRAGMA integrity_check')
    const integrity = integrityRow?.integrity_check ?? 'unknown'
    if (integrity !== 'ok') problems.push(`integrity_check: ${integrity}`)

    const tableRows = this.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    const tables = tableRows.map((row) => row.name)
    for (const required of SQLITE_TABLES) {
      if (!tables.includes(required)) problems.push(`missing table: ${required}`)
    }

    const versionRow = this.get<{ user_version: number }>('PRAGMA user_version')
    const version = versionRow?.user_version ?? -1
    if (version !== this.migrations.length) {
      problems.push(`user_version ${version} != ${this.migrations.length}`)
    }

    const applied = this.appliedMigrations()
    if (applied.length !== this.migrations.length) {
      problems.push(`applied ${applied.length} migrations, expected ${this.migrations.length}`)
    }
    for (let index = 0; index < applied.length; index += 1) {
      const expected = this.migrations[index]
      const actual = applied[index]
      if (!expected || !actual) continue
      if (actual.name !== expected.name) {
        problems.push(`migration order mismatch at ${index}: ${actual.name} != ${expected.name}`)
        break
      }
      if (actual.checksum !== migrationChecksum(expected)) {
        problems.push(`migration checksum mismatch: ${actual.name}`)
      }
    }

    return { ok: problems.length === 0, integrity, tables, version, problems }
  }

  close(): void {
    this.db.close(false)
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        checksum TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      )
    `)

    const applied = this.appliedMigrations()
    if (applied.length > this.migrations.length) {
      throw new FatalError(
        `Database is newer than this app (${applied.length} applied, ${this.migrations.length} known). Downgrades are not supported.`,
        { code: 'migration_ahead' },
      )
    }

    // Forward-only + tamper check: recorded history must be an exact prefix.
    for (let index = 0; index < applied.length; index += 1) {
      const expected = this.migrations[index]
      const actual = applied[index]
      if (!expected || !actual) break
      if (actual.name !== expected.name) {
        throw new FatalError(
          `Migration history mismatch at position ${index}: database has ${actual.name}, code expects ${expected.name}`,
          { code: 'migration_mismatch' },
        )
      }
      if (actual.checksum !== migrationChecksum(expected)) {
        throw new FatalError(`Migration ${actual.name} has been modified after it was applied`, {
          code: 'migration_checksum_mismatch',
        })
      }
    }

    const pending = this.migrations.slice(applied.length)
    const fromVersion = applied.length
    let backupPath: string | null = null
    if (pending.length > 0 && applied.length > 0 && this.backupEnabled) {
      backupPath = this.backup(`pre-v${fromVersion + 1}`)
      if (backupPath === null || !existsSync(backupPath)) {
        throw new FatalError('Refusing to migrate without a verified backup', { code: 'migration_backup_failed' })
      }
    }

    for (const migration of pending) {
      this.transaction(() => {
        this.db.exec(migration.sql)
        this.db
          .prepare('INSERT INTO migrations (name, checksum, applied_at) VALUES (?, ?, ?)')
          .run(migration.name, migrationChecksum(migration), this.now())
      })
    }

    this.db.exec(`PRAGMA user_version = ${this.migrations.length}`)
    this.lastMigrationReport = {
      applied: pending.map((migration) => migration.name),
      backupPath,
      fromVersion,
      toVersion: this.migrations.length,
    }
  }

  private assertHealthy(): void {
    const report = this.verify()
    if (!report.ok) {
      throw new FatalError(`Database verification failed: ${report.problems.join('; ')}`, {
        code: 'database_verify_failed',
        details: report,
      })
    }
  }
}
