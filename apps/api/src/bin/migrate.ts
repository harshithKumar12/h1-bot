import { Pool } from 'pg'
import { loadMigrations, runMigrations } from '../adapters/postgres/migrate.js'

/** Applies pending forward-only migrations. Run with `bun run migrate`. */
const databaseUrl = process.env.DATABASE_URL
if (databaseUrl === undefined || databaseUrl.trim() === '') {
  console.error('DATABASE_URL is required to run migrations.')
  process.exit(1)
}

const pool = new Pool({ connectionString: databaseUrl })
const client = await pool.connect()
try {
  const applied = await runMigrations(client, loadMigrations())
  if (applied.length === 0) console.log('No pending migrations.')
  else console.log(`Applied ${applied.length} migration(s): ${applied.join(', ')}`)
} finally {
  client.release()
  await pool.end()
}
