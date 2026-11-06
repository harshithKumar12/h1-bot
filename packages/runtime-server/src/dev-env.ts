import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FatalError, type SecretsPort } from '@h1bot/contracts'
import { openAICompatibleProviderFromEnv, type EnvProviderConfig } from '@h1bot/harness-adapter'
import { Redactor } from '@h1bot/safety'

/**
 * Dev-only `.env` secret source (S7b).
 *
 * The production path is always the OS credential store (P14). This source is
 * only selected when `H1BOT_DEV_ENV=1`, refuses to run in packaged builds or
 * with `NODE_ENV=production`, and never writes to the file. It exists so a
 * real-model smoke run can use a local `.env` without touching the keychain.
 *
 * Values are kept in memory only. Nothing here logs or serialises a value:
 * `list()` returns names, and redaction values are consumed by `Redactor`.
 */

const DEFAULT_ENV_FILE = '.env'
const DEV_MODEL_SECRET = /^model\.[A-Za-z0-9._-]+\.apiKey$/
const BASE_URL_REDACTION_KEY = 'dev.model.baseUrl'

export class DevEnvError extends FatalError {
  constructor(message: string, code: string) {
    super(message, { code })
    this.name = 'DevEnvError'
  }
}

export interface LoadDevEnvOptions {
  readonly env?: Record<string, string | undefined>
  readonly path?: string
  readonly cwd?: string
}

export interface DevEnvSettings {
  /** Absolute path of the file that was read. Not a secret. */
  readonly path: string
  readonly apiKey: string
  /** Optional: needed for the OpenAI-compatible provider mapping. */
  readonly baseUrl: string | null
  /** Optional: `MODEL_NAME`, either `<provider>/<model>` or a bare model id. */
  readonly modelName: string | null
}

export function isDevEnvEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.H1BOT_DEV_ENV ?? '').trim() === '1'
}

/**
 * A packaged Electron build has no `process.defaultApp`, while a dev launch of
 * the same binary does. `H1BOT_PACKAGED=1` is the explicit override used by the
 * installer/packaging scripts, so neither path silently enables `.env` support.
 */
export function isPackagedBuild(env: Record<string, string | undefined> = process.env): boolean {
  if ((env.H1BOT_PACKAGED ?? '').trim() === '1') return true
  const versions = process.versions as { electron?: string }
  if (versions.electron === undefined) return false
  const self = process as unknown as { defaultApp?: boolean }
  return self.defaultApp !== true
}

function readString(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? null : trimmed
}

/**
 * Minimal dotenv parser: `KEY=VALUE`, comments, blank lines and an optional
 * `export ` prefix. Values are not interpolated; matching quotes are stripped.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const assignment = trimmed.startsWith('export ') ? trimmed.slice('export '.length).trim() : trimmed
    const equals = assignment.indexOf('=')
    if (equals <= 0) continue
    const key = assignment.slice(0, equals).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = assignment.slice(equals + 1).trim()
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/**
 * Read and validate the `.env` file. Fails closed with a message that names the
 * variable or path but never includes a value.
 */
export function loadDevEnv(options: LoadDevEnvOptions = {}): DevEnvSettings {
  const env = options.env ?? process.env
  if (!isDevEnvEnabled(env)) {
    throw new DevEnvError(
      'The .env secret source is disabled. Set H1BOT_DEV_ENV=1 for a local development run.',
      'dev_env_disabled',
    )
  }
  if ((env.NODE_ENV ?? '').trim() === 'production') {
    throw new DevEnvError(
      'The .env secret source is not available when NODE_ENV=production.',
      'dev_env_forbidden',
    )
  }
  if (isPackagedBuild(env)) {
    throw new DevEnvError(
      'The .env secret source is not available in packaged builds. Use the OS credential store.',
      'dev_env_forbidden',
    )
  }

  const path =
    readString(options.path) ??
    readString(env.H1BOT_DEV_ENV_FILE) ??
    resolve(options.cwd ?? process.cwd(), DEFAULT_ENV_FILE)

  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new DevEnvError(
      `H1BOT_DEV_ENV=1 but no .env file was readable at ${path}.`,
      'dev_env_missing',
    )
  }
  const values = parseEnvFile(text)
  const apiKey = readString(values.API_KEY)
  if (apiKey === null) {
    throw new DevEnvError(`The .env file at ${path} has no API_KEY.`, 'dev_env_missing_key')
  }
  const baseUrl = readString(values.BASE_URL)
  const modelName = readString(values.MODEL_NAME)
  return { path, apiKey, baseUrl, modelName }
}

/** Map the dev env to the harness OpenAI-compatible provider config. */
export function providerFromDevEnv(settings: DevEnvSettings): EnvProviderConfig {
  if (settings.modelName === null) {
    throw new DevEnvError('The .env file has no MODEL_NAME.', 'dev_env_missing_model')
  }
  if (settings.baseUrl === null) {
    throw new DevEnvError('The .env file has no BASE_URL.', 'dev_env_missing_base_url')
  }
  return openAICompatibleProviderFromEnv({
    model: settings.modelName,
    baseUrl: settings.baseUrl,
  })
}

function hasUrlCredentials(raw: string | null): boolean {
  if (raw === null) return false
  try {
    const url = new URL(raw)
    if (url.username !== '' || url.password !== '') return true
    for (const key of url.searchParams.keys()) {
      if (/(?:api[_-]?key|key|token|secret|password|auth)/i.test(key)) return true
    }
    return false
  } catch {
    return false
  }
}

/** Credential fragments inside a base URL, so partial leaks are covered too. */
function credentialValues(raw: string | null): string[] {
  if (raw === null) return []
  try {
    const url = new URL(raw)
    const values: string[] = []
    if (url.username !== '') values.push(decodeURIComponent(url.username))
    if (url.password !== '') values.push(decodeURIComponent(url.password))
    for (const [key, value] of url.searchParams.entries()) {
      if (/(?:api[_-]?key|key|token|secret|password|auth)/i.test(key) && value !== '') {
        values.push(value)
      }
    }
    return values
  } catch {
    return []
  }
}

export interface DevRedactionValue {
  /** Variable/field name only; safe to log. */
  readonly name: string
  readonly value: string
}

/**
 * The dev-only SecretsPort. `get()` answers any provider's
 * `model.<provider>.apiKey` with the single API_KEY from `.env`. Writes are
 * refused: the file belongs to the developer, not the app.
 */
export class DevEnvSecrets implements SecretsPort {
  readonly backend = 'env-file (dev only)'
  private readonly settings: DevEnvSettings

  constructor(settings: DevEnvSettings) {
    this.settings = settings
  }

  /** The key every provider uses in this dev mode; never a value. */
  get modelSecretKey(): string {
    const modelName = this.settings.modelName
    const slash = modelName === null ? -1 : modelName.indexOf('/')
    // Must match `openAICompatibleProviderFromEnv`: a bare model id is `openai`.
    const provider = slash > 0 && modelName !== null ? modelName.slice(0, slash) : 'openai'
    return `model.${provider === '' ? 'openai' : provider}.apiKey`
  }

  /** Values the shared redactor must scrub. Names only cross the seam. */
  redactionValues(): readonly DevRedactionValue[] {
    const values: DevRedactionValue[] = [{ name: 'API_KEY', value: this.settings.apiKey }]
    if (hasUrlCredentials(this.settings.baseUrl) && this.settings.baseUrl !== null) {
      values.push({ name: 'BASE_URL', value: this.settings.baseUrl })
      for (const value of credentialValues(this.settings.baseUrl)) {
        values.push({ name: 'BASE_URL', value })
      }
    }
    return values
  }

  async set(): Promise<void> {
    throw new DevEnvError('The dev .env source is read-only.', 'dev_env_read_only')
  }

  async get(key: string): Promise<string | null> {
    if (key === BASE_URL_REDACTION_KEY) {
      return hasUrlCredentials(this.settings.baseUrl) ? this.settings.baseUrl : null
    }
    if (DEV_MODEL_SECRET.test(key)) return this.settings.apiKey
    return null
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null
  }

  async delete(): Promise<void> {
    throw new DevEnvError('The dev .env source is read-only.', 'dev_env_read_only')
  }

  async list(): Promise<string[]> {
    const names = [this.modelSecretKey]
    if (hasUrlCredentials(this.settings.baseUrl)) names.push(BASE_URL_REDACTION_KEY)
    return names
  }
}

/** A redactor pre-loaded with the dev key and any credentialed base URL. */
export function createDevEnvRedactor(settings: DevEnvSettings): Redactor {
  const redactor = new Redactor()
  for (const item of new DevEnvSecrets(settings).redactionValues()) {
    redactor.registerSecret(item.name, item.value)
  }
  return redactor
}

export function createDevEnvSecrets(options: LoadDevEnvOptions = {}): DevEnvSecrets {
  return new DevEnvSecrets(loadDevEnv(options))
}
