import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { assertLoopbackBind } from '@h1bot/safety'
import { DEFAULT_TRANSCRIPTION_MODEL } from './transcription.js'

/**
 * Runtime configuration for the local server (S7).
 *
 * Every value comes from the environment or from the caller. Nothing here is a
 * secret: the device credential lives only in the OS credential store, and the
 * per-launch token is generated at boot and written to a 0600 descriptor.
 */
export interface ServerConfig {
  /** Loopback bind address. Validated loudly; a network address is refused. */
  readonly host: string
  /** 0 asks the OS for a free loopback port (the production default). */
  readonly port: number
  readonly dataDir: string
  readonly dbPath: string
  readonly snapshotDir: string
  /** Default workspace root used when a bot has no explicit folder. */
  readonly workspaceRoot: string
  readonly lockPath: string
  readonly descriptorPath: string
  readonly entitlementCachePath: string
  /**
   * Control-plane (apps/api) base URL. Baked in at build time by the shell
   * (`H1BOT_CONTROL_PLANE_URL`, see `scripts/build-config.mjs`); a dev or beta
   * build may override it with `H1BOT_API_BASE_URL` (never in production).
   */
  readonly apiBaseUrl: string
  readonly accountId: string | null
  /** Public website used for every external link the UI opens. */
  readonly websiteUrl: string
  /**
   * Built renderer directory served on `/` so the desktop UI shares this
   * server's origin (the guard refuses cross-origin calls and CORS preflights).
   * Null when no UI is bundled, e.g. when the server runs headless.
   */
  readonly rendererDir: string | null
  readonly allowedOrigins: readonly string[]
  readonly allowFileOrigin: boolean
  readonly entitlementTtlMs: number
  /** How long a cached entitlement keeps the app usable while offline. */
  readonly offlineGraceMs: number
  readonly controlPlaneTimeoutMs: number
  readonly leaseTtlMs: number
  readonly heartbeatIntervalMs: number
  /** Resume queued/reclaimed tasks when the server boots. */
  readonly autoResume: boolean
  readonly maxConcurrency: number
  /** How often scheduled automation triggers are checked. */
  readonly automationTickMs: number
  /**
   * How often open approval requests are swept: notify a new ask, remind, then
   * escalate (HX3/HX4). A plain interval keeps the retry loop durable.
   */
  readonly approvalTickMs: number
  /**
   * Push-to-talk transcription (D15), the `transcription` feature flag. Off by
   * default: the routes do not exist and the composer offers no microphone.
   */
  readonly transcription: boolean
  /** Model sent to `<endpoint>/audio/transcriptions`; the OpenAI-compatible default. */
  readonly transcriptionModel: string
  readonly transcriptionTimeoutMs: number
  readonly version: string
}

const DEFAULT_WEBSITE_URL = 'https://h1bot.app'

/** The production control plane; overridable only outside the `prod` channel. */
export const DEFAULT_API_BASE_URL = 'https://api.h1bot.app'

function readString(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? null : trimmed
}

function readInt(value: string | undefined, fallback: number, min: number): number {
  const raw = readString(value)
  if (raw === null || !/^\d+$/.test(raw)) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : fallback
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  const raw = readString(value)
  if (raw === null) return fallback
  return raw === '1' || raw.toLowerCase() === 'true'
}

function splitList(value: string | undefined): string[] {
  const raw = readString(value)
  if (raw === null) return []
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/**
 * The renderer origins that may call the local API. Production loads the
 * renderer from disk (`file://`) or from the packaged app scheme; the dev server
 * runs on Vite's port. Loopback origins on a different port are refused by the
 * guard unless they are listed here explicitly.
 */
const DEFAULT_DEV_ORIGINS = ['http://localhost:5273', 'http://127.0.0.1:5273']

export function loadServerConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const host = assertLoopbackBind(readString(env.H1BOT_LOCAL_HOST) ?? '127.0.0.1')
  const dataDir = resolve(readString(env.H1BOT_DATA_DIR) ?? join(homedir(), '.h1bot'))
  const dbPath = readString(env.H1BOT_DB_PATH) ?? join(dataDir, 'h1bot.db')
  if (dbPath !== ':memory:' && !isAbsolute(dbPath)) {
    throw new Error('H1BOT_DB_PATH must be an absolute path')
  }
  const website = readString(env.H1BOT_WEBSITE_URL) ?? DEFAULT_WEBSITE_URL
  const configuredOrigins = splitList(env.H1BOT_ALLOWED_ORIGINS)
  const allowedOrigins = [
    ...new Set([...(configuredOrigins.length > 0 ? configuredOrigins : DEFAULT_DEV_ORIGINS), 'h1bot://app']),
  ]
  const port = readInt(env.H1BOT_LOCAL_PORT, 0, 0)
  // The shell passes the build-time control-plane URL; a dev/beta build may also
  // point somewhere else explicitly (a local apps/api during acceptance runs).
  // A production build always talks to the URL its build configured.
  const channel = (readString(env.H1BOT_CHANNEL) ?? 'dev').toLowerCase()
  const apiOverride =
    channel === 'prod' ? null : readString(env.H1BOT_API_BASE_URL)
  const apiBaseUrl = (
    apiOverride ??
    readString(env.H1BOT_CONTROL_PLANE_URL) ??
    DEFAULT_API_BASE_URL
  ).replace(/\/+$/, '')

  return {
    host,
    port,
    dataDir,
    dbPath,
    snapshotDir: readString(env.H1BOT_SNAPSHOT_DIR) ?? join(dataDir, 'runtime-snapshots'),
    workspaceRoot: readString(env.H1BOT_WORKSPACE_ROOT) ?? join(dataDir, 'workspaces'),
    lockPath: readString(env.H1BOT_LOCK_PATH) ?? join(dataDir, 'local-server.lock'),
    descriptorPath: readString(env.H1BOT_DESCRIPTOR_PATH) ?? join(dataDir, 'local-server.json'),
    entitlementCachePath: readString(env.H1BOT_ENTITLEMENT_CACHE) ?? join(dataDir, 'entitlement-cache.json'),
    apiBaseUrl,
    accountId: readString(env.H1BOT_ACCOUNT_ID),
    websiteUrl: website.replace(/\/$/, ''),
    rendererDir: readString(env.H1BOT_RENDERER_DIR),
    allowedOrigins,
    allowFileOrigin: readBoolean(env.H1BOT_ALLOW_FILE_ORIGIN, true),
    entitlementTtlMs: readInt(env.H1BOT_ENTITLEMENT_TTL_MS, 60_000, 1_000),
    offlineGraceMs: readInt(env.H1BOT_OFFLINE_GRACE_MS, 24 * 60 * 60 * 1000, 0),
    controlPlaneTimeoutMs: readInt(env.H1BOT_CONTROL_PLANE_TIMEOUT_MS, 5_000, 100),
    leaseTtlMs: readInt(env.H1BOT_LEASE_TTL_MS, 15_000, 1_000),
    heartbeatIntervalMs: readInt(env.H1BOT_HEARTBEAT_MS, 2_000, 200),
    autoResume: readBoolean(env.H1BOT_AUTO_RESUME, true),
    maxConcurrency: readInt(env.H1BOT_MAX_CONCURRENCY, 4, 1),
    automationTickMs: readInt(env.H1BOT_AUTOMATION_TICK_MS, 30_000, 1_000),
    approvalTickMs: readInt(env.H1BOT_APPROVAL_TICK_MS, 30_000, 1_000),
    // One switch for the contract's `transcription` feature flag. The renderer
    // has its own half (`VITE_H1BOT_TRANSCRIPTION`); either side alone is inert.
    transcription: readBoolean(env.H1BOT_TRANSCRIPTION, false),
    transcriptionModel: readString(env.H1BOT_TRANSCRIPTION_MODEL) ?? DEFAULT_TRANSCRIPTION_MODEL,
    transcriptionTimeoutMs: readInt(env.H1BOT_TRANSCRIPTION_TIMEOUT_MS, 30_000, 1_000),
    version: readString(env.H1BOT_VERSION) ?? '0.0.0',
  }
}

/** Every external link the renderer opens, derived from one configured origin. */
export interface LinkConfig {
  readonly website: string
  readonly pricing: string
  readonly download: string
  readonly account: string
  readonly computers: string
  readonly pairing: string
}

export function linkConfig(websiteUrl: string): LinkConfig {
  const base = websiteUrl.replace(/\/$/, '')
  return {
    website: base,
    pricing: `${base}/pricing`,
    download: `${base}/download`,
    account: `${base}/account`,
    computers: `${base}/account/computers`,
    pairing: `${base}/device`,
  }
}
