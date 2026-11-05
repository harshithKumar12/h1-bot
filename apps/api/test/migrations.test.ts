import { describe, expect, test } from 'bun:test'
import { POSTGRES_TABLES } from '@h1bot/contracts'
import {
  loadMigrations,
  migrationChecksum,
  planMigrations,
  runMigrations,
  type SqlClient,
} from '../src/adapters/postgres/migrate.js'

class FakeClient implements SqlClient {
  readonly queries: string[] = []
  applied: Array<{ id: string; checksum: string }> = []

  async query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }> {
    this.queries.push(text)
    if (text === 'SELECT id, checksum FROM migrations ORDER BY id') {
      return { rows: this.applied, rowCount: this.applied.length }
    }
    if (text.startsWith('INSERT INTO migrations')) {
      this.applied.push({ id: String(values?.[0]), checksum: String(values?.[1]) })
      return { rows: [], rowCount: 1 }
    }
    return { rows: [], rowCount: null }
  }
}

describe('migrations', () => {
  test('loads numbered .sql files in order', () => {
    const files = loadMigrations()
    expect(files.length).toBeGreaterThan(0)
    expect(files[0]?.id).toBe('001_init.sql')
    const ids = files.map((file) => file.id)
    expect([...ids].toSorted()).toEqual(ids)
    expect(ids.every((id) => /^\d{3}_[a-z0-9_]+\.sql$/.test(id))).toBe(true)
  })

  test('the migrations create every contract table plus sessions', () => {
    const files = loadMigrations()
    const sql = files.map((file) => file.sql).join('\n')
    for (const table of POSTGRES_TABLES) {
      if (table === 'migrations') continue
      expect(sql).toContain(`CREATE TABLE ${table}`)
    }
    expect(sql).toContain('CREATE TABLE sessions')
    expect(sql).not.toMatch(/\b(DROP|TRUNCATE)\b/i)

    // Forward-only: the original file is never edited in place.
    expect(files[0]?.sql ?? '').not.toMatch(/ALTER TABLE/i)
  })

  test('plan applies pending files in order and skips applied ones', () => {
    const files = [
      { id: '002_two.sql', sql: 'SELECT 2' },
      { id: '001_one.sql', sql: 'SELECT 1' },
      { id: '003_three.sql', sql: 'SELECT 3' },
    ]
    const applied = [{ id: '001_one.sql', checksum: migrationChecksum('SELECT 1') }]
    expect(planMigrations(files, applied).map((file) => file.id)).toEqual(['002_two.sql', '003_three.sql'])
    expect(planMigrations(files, files.map((file) => ({ id: file.id, checksum: migrationChecksum(file.sql) })))).toEqual([])
  })

  test('refuses edited, deleted and back-filled migrations', () => {
    const files = [
      { id: '001_one.sql', sql: 'SELECT 1' },
      { id: '002_two.sql', sql: 'SELECT 2' },
      { id: '003_three.sql', sql: 'SELECT 3' },
    ]

    expect(() =>
      planMigrations(files, [{ id: '001_one.sql', checksum: migrationChecksum('SELECT changed') }]),
    ).toThrow(/forward-only/)

    expect(() => planMigrations(files, [{ id: '000_gone.sql', checksum: 'abc' }])).toThrow(/missing from disk/)

    expect(() =>
      planMigrations(files, [
        { id: '001_one.sql', checksum: migrationChecksum('SELECT 1') },
        { id: '003_three.sql', checksum: migrationChecksum('SELECT 3') },
      ]),
    ).toThrow(/forward-only/)

    expect(() =>
      planMigrations(
        [
          { id: '001_one.sql', sql: 'SELECT 1' },
          { id: '001_one.sql', sql: 'SELECT 1' },
        ],
        [],
      ),
    ).toThrow(/Duplicate migration id/)
  })

  test('applies each migration once inside a transaction', async () => {
    const client = new FakeClient()
    const files = [{ id: '001_one.sql', sql: 'CREATE TABLE one ()' }]

    expect(await runMigrations(client, files, 500)).toEqual(['001_one.sql'])
    expect(client.queries).toContain('BEGIN')
    expect(client.queries).toContain('COMMIT')
    expect(client.queries).toContain('CREATE TABLE one ()')
    expect(client.applied).toEqual([{ id: '001_one.sql', checksum: migrationChecksum(files[0]?.sql ?? '') }])

    client.queries.length = 0
    expect(await runMigrations(client, files, 900)).toEqual([])
    expect(client.queries).not.toContain('BEGIN')
  })
})
