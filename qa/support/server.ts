/**
 * A real local server for QA: real single-instance lock, real guard, real
 * `DurableRuntime` on a temp SQLite file, real `PermissionEngine`, real
 * entitlement cache and the real HTTP/SSE routes. Only the model-facing
 * harness and (optionally) the step runner are doubles.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type {
  Entitlement,
  PermissionPort,
  SecretsPort,
} from '../../packages/contracts/src/index.js'
import { DurableRuntime, type StepRunner } from '../../packages/runtime/src/index.js'
import {
  loadServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ServerConfig,
} from '../../packages/runtime-server/src/index.js'
import { InMemorySecretStore, PermissionEngine } from '../../packages/safety/src/index.js'
import {
  cleanupDir,
  jsonCall,
  makeClock,
  qaEntitlement,
  rawRequest,
  serverEnv,
  tempDir,
  writeEntitlementCache,
  type JsonCallOptions,
  type QaClock,
  type RawRequestOptions,
  type RawResponse,
} from './env.js'
import { ScriptedHarness } from './harnesses.js'

export interface QaServerOptions {
  readonly dir?: string
  readonly clock?: QaClock
  /** `null` means no entitlement cache at all (an unpaired/first run). */
  readonly entitlement?: Partial<Entitlement> | null
  readonly fetchedAt?: number
  readonly harness?: ScriptedHarness
  readonly permission?: PermissionPort
  readonly secrets?: SecretsPort
  readonly stepRunner?: StepRunner
  readonly autoResume?: boolean
  readonly env?: Record<string, string | undefined>
  readonly logger?: (line: string) => void
  /** Reuse an already-open runtime instead of creating one. */
  readonly runtime?: DurableRuntime
  readonly maxConcurrency?: number
  /** Keep the temp directory (a restart fixture reopens the same database). */
  readonly keepDir?: boolean
}

export interface QaServer {
  readonly dir: string
  readonly workspaceDir: string
  readonly config: ServerConfig
  readonly handle: LocalServerHandle
  readonly runtime: DurableRuntime
  readonly secrets: SecretsPort
  readonly harness: ScriptedHarness
  readonly clock: QaClock
  readonly logs: string[]
  readonly url: string
  readonly token: string
  /** A guarded, authenticated JSON call (the shape the desktop client uses). */
  request(method: string, path: string, body?: unknown): Promise<Response>
  json<T = unknown>(method: string, path: string, body?: unknown): Promise<T>
  /** The same call, returning status/body instead of throwing on failure. */
  jsonResult<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }>
  /** A raw request for guard attacks; the caller supplies every header. */
  raw(options?: RawRequestOptions & { path?: string }): Promise<RawResponse>
  /** A JSON call to an absolute URL (the real apps/api), not the local server. */
  external(method: string, url: string, body?: unknown, options?: JsonCallOptions): Promise<{
    status: number
    body: unknown
    headers: Headers
  }>
  close(): Promise<void>
}

export async function startQaServer(options: QaServerOptions = {}): Promise<QaServer> {
  const dir = options.dir ?? tempDir('h1bot-qa-server-')
  mkdirSync(dir, { recursive: true })
  const workspaceDir = join(dir, 'workspace')
  mkdirSync(workspaceDir, { recursive: true })

  const clock = options.clock ?? makeClock()
  const env = serverEnv(dir, options.env)
  const config = loadServerConfig(env)

  if (options.entitlement !== null) {
    writeEntitlementCache(
      config.entitlementCachePath,
      qaEntitlement(options.entitlement ?? {}, clock.now()),
      clock.now(),
      options.fetchedAt === undefined ? {} : { fetchedAt: options.fetchedAt },
    )
  }

  const secrets = options.secrets ?? new InMemorySecretStore()
  const harness = options.harness ?? new ScriptedHarness()
  const permission =
    options.permission ?? new PermissionEngine({ now: clock.now })
  const runtime =
    options.runtime ??
    (await DurableRuntime.open({
      dbPath: config.dbPath,
      harness,
      permission,
      secrets,
      workspaceRoot: config.workspaceRoot,
      snapshotDir: config.snapshotDir,
      leaseTtlMs: config.leaseTtlMs,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
      maxConcurrency: options.maxConcurrency ?? config.maxConcurrency,
      now: clock.now,
      ...(options.stepRunner === undefined ? {} : { stepRunner: options.stepRunner }),
    }))

  const logs: string[] = []
  const logger = (line: string): void => {
    logs.push(line)
    options.logger?.(line)
  }

  const handle = await startLocalServer({
    config,
    env,
    secrets,
    permission,
    harness: options.harness ?? harness,
    runtime,
    autoResume: options.autoResume ?? false,
    writeDescriptor: false,
    logger,
    now: clock.now,
  })

  const request = (method: string, path: string, body?: unknown): Promise<Response> => {
    // The guard requires a declared JSON body for non-GET requests.
    const payload = body === undefined && method !== 'GET' && method !== 'HEAD' ? {} : body
    return fetch(`${handle.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${handle.token}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
  }

  const jsonResult = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> => {
    const response = await request(method, path, body)
    const text = await response.text()
    return {
      status: response.status,
      body: (text === '' ? null : JSON.parse(text)) as T,
    }
  }

  const qa: QaServer = {
    dir,
    workspaceDir,
    config,
    handle,
    runtime,
    secrets,
    harness,
    clock,
    logs,
    url: handle.url,
    token: handle.token,
    request,
    async json<T>(method: string, path: string, body?: unknown): Promise<T> {
      const result = await jsonResult<T>(method, path, body)
      if (result.status < 200 || result.status >= 300) {
        throw new Error(`${method} ${path} -> ${result.status}: ${JSON.stringify(result.body)}`)
      }
      return result.body
    },
    jsonResult,
    raw(rawOptions = {}) {
      const { path = '/api/health', ...rest } = rawOptions
      return rawRequest(`${handle.url}${path}`, rest)
    },
    external: (method, url, body, callOptions) => jsonCall(url, method, body, callOptions ?? {}),
    async close() {
      await handle.close()
      await runtime.close()
      if (options.keepDir !== true) cleanupDir(dir)
    },
  }
  return qa
}
