import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Database } from 'bun:sqlite'
import type { ModelRef, PermissionLevel } from '@h1bot/contracts'
import { isPermissionLevel } from '@h1bot/safety'
import { badRequest } from './errors.js'

/**
 * Non-secret desktop settings, persisted in the runtime's own SQLite database
 * (the `settings` table created by `@h1bot/runtime`'s migrations). This is the
 * only place the desktop remembers the endpoint, the default model and the
 * permission default; the renderer never owns them in browser storage.
 *
 * A separate connection to the same file is used because `DurableRuntime`
 * exposes no settings API and `packages/runtime` is outside this package. The
 * table is created if it is missing so tests using `:memory:` still work.
 */
export interface RuntimeSettings {
  /** Control-plane base URL override; `null` means "use the build default". */
  readonly endpoint: string | null
  readonly model: ModelRef | null
  readonly permissionLevel: PermissionLevel | null
}

export const SETTING_KEYS = {
  endpoint: 'endpoint',
  model: 'model',
  permissionLevel: 'permissionLevel',
} as const

interface SettingRow {
  readonly value: string
}

export class SettingsStore {
  private readonly db: Database

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path, { create: true })
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS settings (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL,
         updated_at INTEGER NOT NULL
       )`,
    )
  }

  read(key: string): unknown {
    const row = this.withStatement(
      'SELECT value FROM settings WHERE key = ?',
      (statement) => statement.get(key) as SettingRow | undefined,
    )
    if (row === undefined) return null
    try {
      return JSON.parse(row.value) as unknown
    } catch {
      return null
    }
  }

  write(key: string, value: unknown, now = Date.now()): void {
    this.withStatement(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      (statement) => statement.run(key, JSON.stringify(value), now),
    )
  }

  delete(key: string): void {
    this.withStatement('DELETE FROM settings WHERE key = ?', (statement) => statement.run(key))
  }

  readAll(): RuntimeSettings {
    return {
      endpoint: readEndpoint(this.read(SETTING_KEYS.endpoint)),
      model: readModel(this.read(SETTING_KEYS.model)),
      permissionLevel: readPermission(this.read(SETTING_KEYS.permissionLevel)),
    }
  }

  /** Applies a partial patch; `null` clears a value, `undefined` leaves it. */
  patch(body: unknown, now = Date.now()): RuntimeSettings {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw badRequest('invalid_settings', 'Settings must be a JSON object.')
    }
    const input = body as Record<string, unknown>
    if (input.endpoint !== undefined) {
      if (input.endpoint === null) this.delete(SETTING_KEYS.endpoint)
      else this.write(SETTING_KEYS.endpoint, validEndpoint(input.endpoint), now)
    }
    if (input.model !== undefined) {
      if (input.model === null) this.delete(SETTING_KEYS.model)
      else this.write(SETTING_KEYS.model, validModel(input.model), now)
    }
    if (input.permissionLevel !== undefined) {
      if (input.permissionLevel === null) this.delete(SETTING_KEYS.permissionLevel)
      else this.write(SETTING_KEYS.permissionLevel, validPermission(input.permissionLevel), now)
    }
    return this.readAll()
  }

  close(): void {
    this.db.close(false)
  }

  /**
   * One statement, used once, then finalised.
   *
   * Bun's `close()` does not release a prepared statement's file handle on
   * Windows, and this store holds a second connection to the runtime's
   * database. Finalising keeps the connection from pinning the database file
   * (which also lets tests delete a temporary data directory).
   */
  private withStatement<T>(sql: string, use: (statement: ReturnType<Database['prepare']>) => T): T {
    const statement = this.db.prepare(sql)
    try {
      return use(statement)
    } finally {
      statement.finalize()
    }
  }
}

function readEndpoint(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.replace(/\/+$/, '') : null
}

function readModel(value: unknown): ModelRef | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as { provider?: unknown; model?: unknown }
  if (typeof record.provider !== 'string' || typeof record.model !== 'string') return null
  return { provider: record.provider, model: record.model }
}

function readPermission(value: unknown): PermissionLevel | null {
  return typeof value === 'string' && isPermissionLevel(value) ? value : null
}

function validEndpoint(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('invalid_endpoint', 'The endpoint must be a URL.')
  const trimmed = value.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw badRequest('invalid_endpoint', 'The endpoint must be an http or https URL.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw badRequest('invalid_endpoint', 'The endpoint must be an http or https URL.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw badRequest('invalid_endpoint', 'The endpoint must not contain credentials.')
  }
  return trimmed
}

function validModel(value: unknown): ModelRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_model', 'A model needs a provider and a model name.')
  }
  const record = value as { provider?: unknown; model?: unknown }
  const provider = typeof record.provider === 'string' ? record.provider.trim() : ''
  const model = typeof record.model === 'string' ? record.model.trim() : ''
  if (provider === '' || model === '') {
    throw badRequest('invalid_model', 'A model needs a provider and a model name.')
  }
  return { provider, model }
}

function validPermission(value: unknown): PermissionLevel {
  if (typeof value !== 'string' || !isPermissionLevel(value)) {
    throw badRequest('invalid_permission_level', 'That permission level is not recognised.')
  }
  return value
}
