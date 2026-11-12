import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Database } from 'bun:sqlite'
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  defineOpenAICompatibleProvider,
  type ProviderSpec,
} from '@h1bot/harness-adapter'
import { SECRET_KEYS, type ModelRef, type PermissionLevel } from '@h1bot/contracts'
import { isPermissionLevel } from '@h1bot/safety'
import { badRequest } from './errors.js'

/**
 * Non-secret desktop settings, persisted in the runtime's own SQLite database
 * (the `settings` table created by `@h1bot/runtime`'s migrations). This is the
 * only place the desktop remembers the endpoint, the default model and the
 * permission default; the renderer never owns them in browser storage.
 *
 * Two different endpoints live here:
 * - `modelEndpoint` is the OpenAI-compatible base URL the harness talks to;
 * - `endpoint` is the control-plane override (build default otherwise).
 *
 * A separate connection to the same file is used because `DurableRuntime`
 * exposes no settings API and `packages/runtime` is outside this package. The
 * table is created if it is missing so tests using `:memory:` still work.
 */
export interface RuntimeSettings {
  /** Control-plane base URL override; `null` means "use the build default". */
  readonly endpoint: string | null
  /** OpenAI-compatible base URL for model calls; `null` means "not configured". */
  readonly modelEndpoint: string | null
  readonly model: ModelRef | null
  readonly permissionLevel: PermissionLevel | null
}

export const SETTING_KEYS = {
  endpoint: 'endpoint',
  modelEndpoint: 'modelEndpoint',
  model: 'model',
  permissionLevel: 'permissionLevel',
  credentialExpiresAt: 'credentialExpiresAt',
} as const

/**
 * A bot row needs *some* model (the durable runtime rejects an empty one), but
 * nothing is configured on a fresh install. This sentinel is stored on such a
 * bot and rendered as "no model configured"; `checkModelReady` refuses to start
 * a task until the user saves a real model, so it never reaches a provider.
 */
export const UNCONFIGURED_MODEL_ID = 'unconfigured'

export const UNCONFIGURED_MODEL: ModelRef = {
  provider: OPENAI_COMPATIBLE_PROVIDER_ID,
  model: UNCONFIGURED_MODEL_ID,
}

/** True when a bot (or task) row only holds the placeholder model. */
export function isUnconfiguredModel(model: ModelRef | null | undefined): boolean {
  return model === undefined || model === null || model.model.trim() === '' || model.model === UNCONFIGURED_MODEL_ID
}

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
      modelEndpoint: readEndpoint(this.read(SETTING_KEYS.modelEndpoint)),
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
    if (input.modelEndpoint !== undefined) {
      if (input.modelEndpoint === null) this.delete(SETTING_KEYS.modelEndpoint)
      else this.write(SETTING_KEYS.modelEndpoint, validEndpoint(input.modelEndpoint), now)
    }
    if (input.model !== undefined) {
      // A model set without an explicit provider defaults to the one generic
      // OpenAI-compatible provider; the app never names a vendor.
      const value = input.model === null ? null : withDefaultProvider(input.model)
      if (value === null) this.delete(SETTING_KEYS.model)
      else this.write(SETTING_KEYS.model, validModel(value), now)
    }
    if (input.permissionLevel !== undefined) {
      if (input.permissionLevel === null) this.delete(SETTING_KEYS.permissionLevel)
      else this.write(SETTING_KEYS.permissionLevel, validPermission(input.permissionLevel), now)
    }
    return this.readAll()
  }

  /** The credential lifetime the control plane reported; survives a relaunch. */
  readCredentialExpiresAt(): number | null {
    const value = this.read(SETTING_KEYS.credentialExpiresAt)
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  writeCredentialExpiresAt(value: number | null, now = Date.now()): void {
    if (value === null) this.delete(SETTING_KEYS.credentialExpiresAt)
    else this.write(SETTING_KEYS.credentialExpiresAt, value, now)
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

/** The one accepted endpoint shape: an http(s) URL with no embedded credential. */
export function validEndpoint(value: unknown): string {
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

function withDefaultProvider(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const record = value as { provider?: unknown }
  if (typeof record.provider === 'string' && record.provider.trim() !== '') return value
  return { ...(value as Record<string, unknown>), provider: OPENAI_COMPATIBLE_PROVIDER_ID }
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

/**
 * The model this run should use: the bot's own reference when it names a real
 * model, otherwise the one saved in Settings. `null` means nothing is
 * configured.
 */
export function modelForBot(settings: SettingsStore, bot: ModelRef | null | undefined): ModelRef | null {
  if (bot !== undefined && bot !== null && !isUnconfiguredModel(bot)) return bot
  return settings.readAll().model
}

const DEFAULT_CONTEXT_LIMIT = 128_000
const DEFAULT_OUTPUT_LIMIT = 8_192

/**
 * Turn the saved endpoint + model name into the one generic OpenAI-compatible
 * provider the harness drives (F4). This is what makes Settings real: the
 * provider is built from what the user typed, at the moment a run starts.
 *
 * `null` means Settings is incomplete, which the caller turns into the
 * "Set up a model" state instead of a fatal error.
 */
export function providerFromSettings(settings: SettingsStore): ProviderSpec | null {
  const current = settings.readAll()
  const model = current.model
  if (current.modelEndpoint === null || model === null || isUnconfiguredModel(model)) return null
  return defineOpenAICompatibleProvider({
    id: model.provider,
    label: 'OpenAI-compatible',
    baseUrl: current.modelEndpoint,
    defaultModel: model.model,
    models: [
      {
        id: model.model,
        name: model.model,
        contextLimit: DEFAULT_CONTEXT_LIMIT,
        outputLimit: DEFAULT_OUTPUT_LIMIT,
      },
    ],
    // The endpoint is arbitrary, so assume no parallel tool calling: one call
    // per turn is what every OpenAI-compatible server can do.
    parallelToolCalls: false,
  })
}

/** Everything a run needs to know before the harness touches a model. */
export type ModelReadiness =
  | { readonly ready: true; readonly model: ModelRef }
  | { readonly ready: false; readonly code: 'model_missing' | 'model_key_missing'; readonly message: string }

/** The answer to `POST /api/settings/test`: did the endpoint take the key and model? */
export interface ConnectionTestResult {
  readonly ok: boolean
  readonly message: string
}

const CONNECTION_TIMEOUT_MS = 15_000

/**
 * The real Test connection check (S10 run 2, F4).
 *
 * It makes one minimal chat request against the endpoint with the stored key, so
 * the user learns whether base URL, key and model name work together before a
 * task fails. Unsaved values in the dialog may be tested by passing them in.
 * Nothing is written; the key only ever goes to the user's own endpoint, and no
 * message ever contains it.
 */
export async function testModelConnection(options: {
  readonly settings: SettingsStore
  readonly secrets: { get(key: string): Promise<string | null> }
  readonly fetchImpl?: typeof fetch
  readonly endpoint?: unknown
  readonly model?: unknown
}): Promise<ConnectionTestResult> {
  const current = options.settings.readAll()
  let endpoint = current.modelEndpoint
  if (options.endpoint !== undefined) {
    try {
      endpoint = validEndpoint(options.endpoint)
    } catch {
      return { ok: false, message: 'The endpoint must be an http or https URL.' }
    }
  }
  if (endpoint === null) return { ok: false, message: 'Add the endpoint base URL first.' }

  let model: ModelRef | null = current.model
  if (options.model !== undefined) {
    try {
      model = validModel(withDefaultProvider(options.model))
    } catch {
      return { ok: false, message: 'Add the model name first.' }
    }
  }
  if (model === null || isUnconfiguredModel(model)) {
    return { ok: false, message: 'Add the model name first.' }
  }

  const key = await options.secrets.get(SECRET_KEYS.modelApiKey(model.provider))
  if (key === null || key.trim() === '') return { ok: false, message: 'Add an API key first.' }

  const call = options.fetchImpl ?? fetch
  const url = `${endpoint.replace(/\/+$/, '')}/chat/completions`
  let response: Response
  try {
    response = await call(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key.trim()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, message: 'Could not reach the endpoint. Check the base URL and your connection.' }
  }

  // Drain the body so the connection is released; the content is not needed.
  await response.text().catch(() => '')
  if (response.ok) return { ok: true, message: 'Connected. The endpoint answered for this model.' }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: 'The endpoint rejected the API key. Check the key and try again.' }
  }
  if (response.status === 404) {
    return { ok: false, message: 'The endpoint did not recognise this model. Check the model name.' }
  }
  return { ok: false, message: `The endpoint answered ${response.status}. Check the settings and try again.` }
}

/**
 * Fail before a task is created rather than after it starts: a task that cannot
 * reach a model must never enter the queue (S10 run 2, F4).
 */
export async function checkModelReady(
  settings: SettingsStore,
  secrets: { get(key: string): Promise<string | null> },
  bot: ModelRef | null | undefined,
): Promise<ModelReadiness> {
  const model = modelForBot(settings, bot)
  if (model === null || isUnconfiguredModel(model)) {
    return {
      ready: false,
      code: 'model_missing',
      message: 'Set up a model in Settings before starting a task.',
    }
  }
  const key = await secrets.get(SECRET_KEYS.modelApiKey(model.provider))
  if (key === null || key.trim() === '') {
    return {
      ready: false,
      code: 'model_key_missing',
      message: 'Add an API key in Settings before starting a task.',
    }
  }
  return { ready: true, model }
}
