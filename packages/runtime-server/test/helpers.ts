import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  makeEvent,
  SECRET_KEYS,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type PermissionContext,
  type PermissionDecision,
  type PermissionPort,
  type ToolCall,
  type ToolCallResult,
  type ApprovalResult,
  type Entitlement,
  type RuntimePort,
  type SecretsPort,
} from '@h1bot/contracts'
import { OPENAI_COMPATIBLE_PROVIDER_ID } from '@h1bot/harness-adapter'
import { DurableRuntime } from '@h1bot/runtime'
import { InMemorySecretStore } from '@h1bot/safety'
import { loadServerConfig, startLocalServer, type LocalServerHandle } from '../src/index.js'
import type { TranscriptionService } from '../src/index.js'

/**
 * Test-only doubles. No network, no OS credential store, no real model key.
 */

export class FakeHarness implements HarnessPort {
  private counter = 0
  private readonly runs = new Map<string, { options: HarnessStartOptions; seq: number }>()
  readonly started: HarnessStartOptions[] = []

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.counter += 1
    const runId = `run_test_${this.counter}`
    this.runs.set(runId, { options, seq: 0 })
    this.started.push(options)
    return { runId }
  }

  async stream(runId: string, handler: (event: EventEnvelope) => void, signal?: AbortSignal): Promise<void> {
    const run = this.runs.get(runId)
    if (run === undefined) return
    run.seq += 1
    handler(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'agent.message',
          payload: { text: `Working on: ${run.options.goal}` },
        },
        run.seq,
      ),
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    if (signal?.aborted) return
    run.seq += 1
    handler(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'agent.message',
          payload: { text: 'Done with this step.' },
        },
        run.seq,
      ),
    )
  }

  async callTool(_request: { runId: string; call: ToolCall }): Promise<ToolCallResult> {
    return { ok: true }
  }

  async stop(_runId: string): Promise<void> {
    return undefined
  }

  isRunning(_runId: string): boolean {
    return false
  }
}

export class AllowPermission implements PermissionPort {
  async check(_context: PermissionContext, _call: ToolCall): Promise<PermissionDecision> {
    return 'allow'
  }

  async requestApproval(
    context: PermissionContext,
    _call: ToolCall,
    _reason: string,
  ): Promise<ApprovalResult> {
    return { requestId: `apr_${context.taskId}` as never, outcome: 'approved', decidedAt: Date.now() }
  }
}

export interface TestServer {
  readonly handle: LocalServerHandle
  readonly url: string
  readonly token: string
  readonly runtime: DurableRuntime
  readonly config: ReturnType<typeof loadServerConfig>
  readonly harness: FakeHarness
  readonly secrets: InMemorySecretStore
  /** The scratch directory (or the caller-provided `dataDir`) this server used. */
  readonly dir: string
  request(method: string, path: string, body?: unknown): Promise<Response>
  json<T = unknown>(method: string, path: string, body?: unknown): Promise<T>
  close(): Promise<void>
}

export interface TestServerOptions {
  readonly entitlement?: Partial<Entitlement> | null
  readonly now?: number
  readonly autoResume?: boolean
  /** Reuse an on-disk database (defaults to `:memory:`). */
  readonly dbPath?: string
  /** Reuse an on-disk data dir (defaults to a throwaway temp dir). */
  readonly dataDir?: string
  /** When clear is true (default), `close()` removes the scratch dir/db. */
  readonly keepDataDir?: boolean
  /** Built UI directory to serve on `/`, when a test exercises the desktop route. */
  readonly rendererDir?: string
  /** Fake control plane for pairing/entitlement calls. */
  readonly fetchImpl?: typeof fetch
  /** Extra environment for `loadServerConfig` (e.g. a control-plane URL). */
  readonly env?: Record<string, string>
  /** Share a credential store across two servers, as a relaunch would. */
  readonly secrets?: SecretsPort
  /**
   * Save an endpoint, model name and API key before the test runs, so the
   * server behaves like an install the user has configured. Pass `false` to
   * exercise the "no model yet" path.
   */
  readonly configureModel?: boolean
  /** Open the injected runtime with the `memory` feature flag on (M1/FB8). */
  readonly memory?: boolean
  /** Push-to-talk service (D15); omit to exercise the flag-off routes. */
  readonly transcription?: TranscriptionService | null
  /** Receives the server's own log lines (already redacted); default discards them. */
  readonly logger?: (line: string) => void
  /** C0 feature overrides; every flag stays off unless a test turns it on. */
  readonly features?: Partial<Record<import('@h1bot/contracts').FeatureFlagName, boolean>>
  /** Inject a browser backend so a test never launches a real browser. */
  readonly browserBackend?: import('@h1bot/automation').BrowserBackend
}

/** The endpoint and model name a configured test install uses. */
export const TEST_MODEL = {
  endpoint: 'https://model.example.test/v1',
  model: 'test-model',
} as const

export function testEntitlement(overrides: Partial<Entitlement> = {}, now = Date.now()): Entitlement {
  return {
    accountId: 'acct_test',
    plan: 'monthly',
    status: 'active',
    botLimit: 10,
    botsUsed: 0,
    deviceLimit: 3,
    trialEndsAt: now - 86_400_000,
    periodEndsAt: now + 30 * 86_400_000,
    features: { automation: true, integrations: true },
    updatedAt: now,
    ...overrides,
  }
}

/** Write the on-disk cache the entitlement service reads at boot (A7). */
export function writeEntitlementCache(path: string, entitlement: Entitlement, now = Date.now()): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      accountId: entitlement.accountId,
      entitlement,
      account: { email: 'ada@example.com', name: 'Ada Rao' },
      devices: 2,
      fetchedAt: now,
    }),
    { mode: 0o600 },
  )
}

export async function createTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const dir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'h1bot-s7-'))
  const dbPath = options.dbPath ?? ':memory:'
  const keep = options.keepDataDir === true
  const now = options.now ?? Date.now()
  const config = loadServerConfig({
    H1BOT_DATA_DIR: dir,
    H1BOT_DB_PATH: dbPath,
    H1BOT_SNAPSHOT_DIR: join(dir, 'snapshots'),
    H1BOT_WORKSPACE_ROOT: join(dir, 'workspaces'),
    H1BOT_LOCK_PATH: join(dir, 'local-server.lock'),
    H1BOT_DESCRIPTOR_PATH: join(dir, 'local-server.json'),
    H1BOT_ENTITLEMENT_CACHE: join(dir, 'entitlement-cache.json'),
    H1BOT_LOCAL_PORT: '0',
    H1BOT_LOCAL_HOST: '127.0.0.1',
    H1BOT_AUTO_RESUME: 'false',
    ...(options.rendererDir === undefined ? {} : { H1BOT_RENDERER_DIR: options.rendererDir }),
    ...options.env,
  })
  const entitlement = options.entitlement === null ? null : testEntitlement(options.entitlement ?? {}, now)
  if (entitlement !== null) writeEntitlementCache(config.entitlementCachePath, entitlement, now)

  const secrets = options.secrets ?? new InMemorySecretStore()
  const harness = new FakeHarness()
  const permission = new AllowPermission()
  const runtime = await DurableRuntime.open({
    dbPath,
    harness,
    permission,
    secrets,
    snapshotDir: config.snapshotDir,
    ownerId: 'test-owner',
    ...(options.now === undefined ? {} : { now: () => now }),
    ...(options.memory === true ? { features: { memory: true } } : {}),
  })

  const handle = await startLocalServer({
    config,
    secrets,
    harness,
    permission,
    runtime,
    autoResume: options.autoResume ?? false,
    writeDescriptor: false,
    logger: options.logger ?? (() => undefined),
    now: () => now,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.transcription === undefined ? {} : { transcription: options.transcription }),
    ...(options.features === undefined ? {} : { features: options.features }),
    ...(options.browserBackend === undefined ? {} : { browserBackend: options.browserBackend }),
  })

  const token = handle.token
  const request = (method: string, path: string, body?: unknown): Promise<Response> => {
    // The guard requires a declared JSON body for non-GET requests, so an
    // action with no payload still sends an empty object.
    const payload =
      body === undefined && method !== 'GET' && method !== 'HEAD' ? {} : body
    return fetch(`${handle.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
  }

  // Most tests want an install whose model is configured: without one the
  // server refuses to start a task (S10 run 2, F4).
  if (options.configureModel !== false) {
    await secrets.set(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID), 'test-key')
    await request('PATCH', '/api/settings', {
      modelEndpoint: TEST_MODEL.endpoint,
      model: { provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: TEST_MODEL.model },
    })
  }

  return {
    handle,
    url: handle.url,
    token,
    runtime,
    config,
    harness,
    secrets,
    dir,
    request,
    async json<T>(method: string, path: string, body?: unknown): Promise<T> {
      const response = await request(method, path, body)
      const text = await response.text()
      if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`)
      return JSON.parse(text) as T
    },
    async close(): Promise<void> {
      await handle.close()
      await runtime.close()
      if (!keep) rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Poll a predicate; used instead of fixed sleeps for durable state changes. */
export async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export type { RuntimePort }
