import { describe, expect, test } from 'bun:test'
import { Pool } from 'pg'
import { MemoryStore } from '../src/adapters/memory-store.js'
import { PostgresStore } from '../src/adapters/postgres/pg-store.js'
import { exerciseStore } from './support/store-exercise.js'

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`

describe('store contract (memory)', () => {
  test('behaves like the production store', async () => {
    await exerciseStore(new MemoryStore(), `memory-${stamp}`)
  })

  test('transaction exposes the same operations', async () => {
    const store = new MemoryStore()
    const id = await store.transaction(async (tx) => {
      await tx.createAccount({
        id: 'tx-1',
        email: `tx-${stamp}@example.com`,
        name: '',
        passwordHash: 'h',
        createdAt: 1000,
        updatedAt: 1000,
      })
      return (await tx.findAccountById('tx-1'))?.id
    })
    expect(id).toBe('tx-1')
  })

  test('a failed transaction discards its writes', async () => {
    const store = new MemoryStore()
    const id = `tx-rollback-${stamp}`
    await expect(
      store.transaction(async (tx) => {
        await tx.createAccount({
          id,
          email: `${id}@example.com`,
          name: '',
          passwordHash: 'h',
          createdAt: 1000,
          updatedAt: 1000,
        })
        throw new Error('conflict after the write')
      }),
    ).rejects.toThrow('conflict after the write')
    expect(await store.findAccountById(id)).toBeNull()
  })
})

const pgUrl = process.env.H1BOT_TEST_DATABASE_URL

if (pgUrl === undefined) {
  test.skip('store contract (live postgres): set H1BOT_TEST_DATABASE_URL to run', () => {})
} else {
  test('store contract (live postgres)', async () => {
    const pool = new Pool({ connectionString: pgUrl })
    try {
      await pool.query('TRUNCATE webhook_events, subscriptions, entitlements, devices, sessions, accounts CASCADE')
      await exerciseStore(PostgresStore.fromPool(pool), `pg-${stamp}`)
    } finally {
      await pool.end()
    }
  })
}
