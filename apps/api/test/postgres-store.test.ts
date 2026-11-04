import { describe, expect, test } from 'bun:test'
import { PGlite } from '@electric-sql/pglite'
import type { Pool } from 'pg'
import { loadMigrations, migrationChecksum, runMigrations, type SqlClient } from '../src/adapters/postgres/migrate.js'
import { PostgresStore } from '../src/adapters/postgres/pg-store.js'
import { exerciseStore } from './support/store-exercise.js'

/**
 * Runs the real migration SQL and every Postgres statement against PGlite
 * (Postgres compiled to WASM), so the schema and queries are exercised in CI
 * without a database server. Set `H1BOT_TEST_DATABASE_URL` to run the same
 * store suite against a live server (`store-contract.test.ts`).
 */

interface PgliteResult {
  readonly rows: Array<Record<string, unknown>>
  readonly affectedRows?: number
}

const db = new PGlite()

const client = {
  async query(text: string, values?: unknown[]) {
    const result = (await db.query(text, values)) as unknown as PgliteResult
    return { rows: result.rows, rowCount: result.affectedRows ?? null }
  },
}

/** Minimal `Pool` shape used by PostgresStore (query + connect + release). */
const pool = {
  query: (text: string, values?: unknown[]) => client.query(text, values),
  connect: async () => ({ ...client, release: () => undefined }),
}

const migrations = loadMigrations()
for (const migration of migrations) {
  await db.exec(migration.sql)
}

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`

describe('postgres adapter against embedded Postgres', () => {
  test('the initial migration applies cleanly and runMigrations treats it as done', async () => {
    await db.exec(
      'CREATE TABLE IF NOT EXISTS migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)',
    )
    for (const migration of migrations) {
      await db.query('INSERT INTO migrations (id, checksum, applied_at) VALUES ($1, $2, $3)', [
        migration.id,
        migrationChecksum(migration.sql),
        1000,
      ])
    }
    expect(await runMigrations(client as unknown as SqlClient, migrations, 2000)).toEqual([])
  })

  test('every store operation works against the migrated schema', async () => {
    await exerciseStore(PostgresStore.fromPool(pool as unknown as Pool), `pglite-${stamp}`)
  })

  test('the schema enforces plan, status and foreign keys', async () => {
    await db.query(
      'INSERT INTO accounts (id, email, password_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)',
      [`constraint-${stamp}`, `constraint-${stamp}@example.com`, 'hash', 1, 1],
    )
    await expect(
      db.query(
        `INSERT INTO entitlements (account_id, plan, status, bots_used, trial_ends_at, period_ends_at, updated_at)
         VALUES ($1, 'platinum', 'active', 0, NULL, NULL, 1)`,
        [`constraint-${stamp}`],
      ),
    ).rejects.toBeTruthy()
    await expect(
      db.query(
        `INSERT INTO entitlements (account_id, plan, status, bots_used, trial_ends_at, period_ends_at, updated_at)
         VALUES ('missing-account', 'trial', 'trial', 0, NULL, NULL, 1)`,
      ),
    ).rejects.toBeTruthy()
  })
})
