import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import {
  FEATURE_FLAGS,
  isFeatureEnabled,
  type FeatureFlagName,
  type HarnessPort,
  type PermissionPort,
  type PolicyPort,
  type SecretsPort,
} from '@h1bot/contracts'
import { DurableRuntime, type RecoveryReport } from '@h1bot/runtime'
import { SqliteTriggerDedupeStore } from '@h1bot/automation'
import type { BrowserBackend } from '@h1bot/automation'
import {
  ProviderRegistry,
  createHarnessAdapter,
  type ProviderSpec,
} from '@h1bot/harness-adapter'
import {
  LocalApiGuard,
  Redactor,
  TieredPolicy,
  createLaunchToken,
  createOsSecrets,
  type OsSecretStore,
} from '@h1bot/safety'
import {
  CredentialBroker,
  FileSandbox,
  InMemoryLeaseStore,
  SqliteSandboxStore,
} from '../../sandbox/src/index.js'
import { ApprovalBroker } from './approvals.js'
import { wireHarness, type HarnessBridge } from './bridge.js'
import { AutomationService } from './automation.js'
import { BrowserService } from './browser.js'
import { SqliteAutomationStore } from './automation-store.js'
import { loadServerConfig, type ServerConfig } from './config.js'
import { DevicePairingService } from './pairing-service.js'
import { SettingsStore, providerFromSettings } from './settings.js'
import { TranscriptionService } from './transcription.js'
import {
  DevEnvSecrets,
  createDevEnvSecrets,
  isDevEnvEnabled,
} from './dev-env.js'
import { EntitlementService } from './entitlement.js'
import { RuntimeEventHub } from './event-hub.js'
import { InstanceLock } from './instance-lock.js'
import { PolicyApprovalPermission } from './policy-permission.js'
import { createRequestHandler, type LocalServerOptions } from './server.js'
import { BotWorkspaceStore } from './workspace-store.js'

function startingHandler(
  _req: import('node:http').IncomingMessage,
  res: import('node:http').ServerResponse,
): void {
  res.statusCode = 503
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ error: { code: 'starting', message: 'The local server is still starting.' } }))
}

/**
 * Boot the loopback local server (S7).
 *
 * Order matters:
 * 1. take the single-instance lock (R11) — a second window gets a clear error;
 * 2. open the durable runtime and reclaim stale leases (R12/R13);
 * 3. wire permissions -> harness -> runtime -> entitlement -> events;
 * 4. listen on a loopback port, then build the guard with that exact port;
 * 5. publish a descriptor for the shell, renew the lease and resume work.
 *
 * The launch token exists only in this process and in the descriptor file (which
 * is mode 0600). It is never logged and never returned by an API route.
 */

export interface StartLocalServerOptions {
  readonly config?: ServerConfig
  readonly env?: Record<string, string | undefined>
  readonly secrets?: SecretsPort
  readonly permission?: PermissionPort
  /** Inject the tiered policy (tests); defaults to `TieredPolicy`. */
  readonly policy?: PolicyPort
  readonly harness?: HarnessPort
  /** Extra providers for the default harness, e.g. one built from `.env`. */
  readonly providers?: readonly ProviderSpec[]
  /** Shared redactor; a dev `.env` source pre-loads its key and base URL. */
  readonly redactor?: Redactor
  /** Inject a pre-opened runtime (tests). The caller then owns closing it. */
  readonly runtime?: DurableRuntime
  readonly host?: string
  readonly port?: number
  readonly autoResume?: boolean
  readonly logger?: (line: string) => void
  readonly now?: () => number
  readonly fetchImpl?: typeof fetch
  readonly writeDescriptor?: boolean
  readonly lockTtlMs?: number
  /**
   * Explicit feature-flag overrides for a runtime this call opens. The server
   * ships `memory` on; each bot still stays inert until the user opts it in.
   * Any other flag stays off unless the caller (or `H1BOT_FEATURE_<NAME>=1`
   * in the environment) turns it on.
   */
  readonly features?: Partial<Record<FeatureFlagName, boolean>>
  /**
   * Push-to-talk service (D15). Omitted builds one from Settings when
   * `H1BOT_TRANSCRIPTION=1`; `null` keeps the routes unmounted.
   */
  readonly transcription?: TranscriptionService | null
  /** Inject a browser backend (tests); defaults to the real CDP backend. */
  readonly browserBackend?: BrowserBackend
}

export interface LocalServerHandle {
  readonly url: string
  readonly port: number
  readonly token: string
  readonly config: ServerConfig
  readonly runtime: DurableRuntime
  readonly entitlement: EntitlementService
  readonly guard: LocalApiGuard
  readonly hub: RuntimeEventHub
  readonly approvals: ApprovalBroker
  readonly harness: HarnessBridge
  readonly automation: AutomationService
  readonly browser: BrowserService
  readonly recovery: RecoveryReport
  readonly descriptorPath: string
  readonly startedAt: number
  close(): Promise<void>
}

function descriptorPathFor(config: ServerConfig): string {
  return config.descriptorPath
}

function writeDescriptor(path: string, value: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(temporary, path)
}

/**
 * C0 feature flags are off by default. Only the flags a session has actually
 * wired are read from the environment; the rest stay at their contract default.
 */
function featureOverrides(env: Record<string, string | undefined>): Partial<Record<FeatureFlagName, boolean>> {
  const overrides: Partial<Record<FeatureFlagName, boolean>> = {}
  if (readFlag(env.H1BOT_FEATURE_BROWSER_DRIVER)) overrides[FEATURE_FLAGS.browserDriver] = true
  return overrides
}

function readFlag(value: string | undefined): boolean {
  const raw = value?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}

function splitEnvList(value: string | undefined): string[] {
  if (value === undefined) return []
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

function listen(server: Server, port: number, host: string): Promise<AddressInfo> {
  return new Promise<AddressInfo>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve(server.address() as AddressInfo)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

/**
 * Teach the server redactor every stored value. A store failure is not fatal:
 * a missing credential must never stop the local server from starting.
 */
async function registerStoredSecrets(secrets: SecretsPort, redactor: Redactor): Promise<void> {
  let names: readonly string[]
  try {
    names = await secrets.list()
  } catch {
    return
  }
  for (const name of names) {
    try {
      redactor.registerSecret(name, await secrets.get(name))
    } catch {
      // Skip an unreadable entry; the rest still redact.
    }
  }
}

export async function startLocalServer(
  options: StartLocalServerOptions = {},
): Promise<LocalServerHandle> {
  const env = options.env ?? process.env
  const config = options.config ?? loadServerConfig(env)
  const features = options.features ?? featureOverrides(env)
  const sink = options.logger ?? ((line: string) => console.error(`[h1bot] ${line}`))
  const redactor = options.redactor ?? new Redactor()
  const logger = (line: string): void => sink(redactor.redactText(line))
  const now = options.now ?? (() => Date.now())
  const startedAt = now()

  const lock = InstanceLock.acquire({
    path: config.lockPath,
    ttlMs: options.lockTtlMs ?? config.leaseTtlMs,
    version: config.version,
  })

  let runtime = options.runtime
  let ownsRuntime = false
  // The permission gate is built before the runtime exists (the runtime needs a
  // harness, the harness needs the gate) and reads through this ref afterwards.
  let runtimeRef: DurableRuntime | undefined = options.runtime
  let secrets: SecretsPort | null = options.secrets ?? null
  let devSecrets: DevEnvSecrets | null = null
  const approvals = new ApprovalBroker({ now })
  let server: Server | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let approvalTick: ReturnType<typeof setInterval> | null = null
  let approvalTicking = false
  let automation: AutomationService | null = null
  let browser: BrowserService | null = null
  let settings: SettingsStore | null = null
  let closed = false

  try {
    if (secrets === null) {
      if (isDevEnvEnabled(env)) {
        devSecrets = createDevEnvSecrets({ env })
        secrets = devSecrets
      } else {
        const store: OsSecretStore = createOsSecrets()
        secrets = store
      }
    } else if (secrets instanceof DevEnvSecrets) {
      devSecrets = secrets
    }
    // Redact before the harness or any route can see a value. The durable
    // runtime registers its own copy through SecretsPort.list(); the server
    // needs the values too because it may read durable rows that predate a
    // restart and because it logs request failures.
    if (devSecrets !== null) {
      for (const item of devSecrets.redactionValues()) {
        redactor.registerSecret(item.name, item.value)
      }
    } else {
      await registerStoredSecrets(secrets, redactor)
    }
    const policy = options.policy ?? new TieredPolicy({ now })
    // F1/F4: one policy for the durable runner and the in-core tool gate, so
    // the two can never disagree about the same call. A tool the vendored
    // harness runs inside its own agent loop never reaches the durable
    // approval path, so an Ask becomes a real human approval through the
    // broker instead of failing closed (P4).
    const permission =
      options.permission ??
      new PolicyApprovalPermission({
        policy,
        approvals,
        autonomyFor: (botId) => runtimeRef?.getAutonomy(botId) ?? 'act_within_limits',
        standingApprovalsFor: (botId) => runtimeRef?.listStandingApprovals(botId) ?? [],
      })
    // HX16: the provider key is leased per run and revoked when the run ends.
    // Leases live in memory on purpose: a lease must never outlive the process
    // that issued it, and every run revokes its own on finish/failure/stop.
    const credentials = new CredentialBroker({
      secrets,
      store: new InMemoryLeaseStore(),
      now,
      redactor,
    })
    // Settings must exist before the harness: the saved endpoint and model name
    // become the provider the harness drives (F4).
    const settingsStore = new SettingsStore(config.dbPath)
    settings = settingsStore
    const harness =
      options.harness ??
      createHarnessAdapter({
        secrets,
        permission,
        credentials,
        redact: (text: string) => redactor.redactText(text),
        providers: new ProviderRegistry(options.providers ?? [], {
          resolveMissing: (ref) => {
            const built = providerFromSettings(settingsStore)
            return built !== null && built.id === ref.provider ? built : null
          },
        }),
      })

    if (runtime === undefined) {
      runtime = await DurableRuntime.open({
        dbPath: config.dbPath,
        harness,
        permission,
        policy,
        secrets,
        ...(config.workspaceRoot === undefined ? {} : { workspaceRoot: config.workspaceRoot }),
        snapshotDir: config.snapshotDir,
        leaseTtlMs: config.leaseTtlMs,
        heartbeatIntervalMs: config.heartbeatIntervalMs,
        maxConcurrency: config.maxConcurrency,
        ...(options.now === undefined ? {} : { now: options.now }),
        // M1/FB8: the user surface exists, but every bot defaults to off.
        features: options.features ?? { memory: true },
      })
      ownsRuntime = true
    }
    const activeRuntime = runtime
    runtimeRef = activeRuntime
    approvals.attach(activeRuntime)
    // The bounded workspace proves its root by real path before the first tool
    // runs, so the root must exist before any task starts.
    try {
      mkdirSync(config.workspaceRoot, { recursive: true, mode: 0o700 })
    } catch (error) {
      throw new Error(
        `The workspace root could not be created: ${config.workspaceRoot} (${
          error instanceof Error ? error.message : String(error)
        })`,
        { cause: error },
      )
    }
    const workspaceStore = new BotWorkspaceStore(
      join(config.dataDir, 'bot-workspaces.json'),
      config.workspaceRoot,
    )
    // HX6: every step runs in the bot's sandbox folder. The durable store needs
    // the runtime's own database, so the sandbox is attached right after open.
    // A bot that has a folder of its own keeps it; the sandbox is the fallback.
    const sandbox = new FileSandbox({ store: new SqliteSandboxStore(activeRuntime.database), now })
    activeRuntime.attachSandbox(
      sandbox,
      config.workspaceRoot,
      (botId) => workspaceStore.get(botId) !== null,
    )

    const recovery = await activeRuntime.recoverInterrupted()
    for (const taskId of recovery.reclaimed) {
      // Reclaimed work is re-leased when it runs; nothing else to do here.
      logger(`recovered stale task ${taskId}`)
    }

    // WP-H: approvals, budgets, take-over and sandbox all read through to the
    // runtime's own SQLite file, so a restart loses nothing and no handler
    // holds a promise, socket or thread open.
    const harnessBridge = wireHarness({ runtime: activeRuntime, sandbox, policy, now })

    const entitlement = new EntitlementService({
      accountId: config.accountId,
      client: null,
      cachePath: config.entitlementCachePath,
      ttlMs: config.entitlementTtlMs,
      offlineGraceMs: config.offlineGraceMs,
      now,
    })
    const pairing = new DevicePairingService({
      config,
      secrets,
      settings: settingsStore,
      entitlement,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      now,
      logger,
    })
    // The credential lives in the OS store, so the client is built at runtime
    // rather than from `H1BOT_CONTROL_PLANE_TOKEN`.
    await pairing.load()
    const hub = new RuntimeEventHub(activeRuntime)
    hub.watchAll(await activeRuntime.listTasks())
    const automationStore = new SqliteAutomationStore(activeRuntime.database, now)
    const automationService = new AutomationService({
      runtime: activeRuntime,
      permission,
      entitlement,
      secrets,
      accountId: () => entitlement.accountId,
      now,
      logger,
      tickMs: config.automationTickMs,
      persistence: automationStore,
      // HX5: a replayed webhook or schedule is a duplicate, even after restart.
      dedupeStore: new SqliteTriggerDedupeStore(activeRuntime.database.raw),
    })
    automation = automationService

    // FB7: browser control is flag-gated. With the flag off the service is inert
    // and launches nothing; the route reports `enabled: false`.
    browser = new BrowserService({
      enabled: isFeatureEnabled(FEATURE_FLAGS.browserDriver, features),
      dataDir: config.dataDir,
      permission,
      runtime: activeRuntime,
      workspaceFor: (botId) => workspaceStore.resolveFor(botId, workspaceStore.get(botId)),
      headless: readFlag(env.H1BOT_BROWSER_HEADLESS),
      allowedHosts: splitEnvList(env.H1BOT_BROWSER_ALLOWED_HOSTS),
      ...(options.browserBackend === undefined ? {} : { backend: options.browserBackend }),
      now,
      logger,
    })
    const browserService = browser

    const requestedPort = options.port ?? config.port
    const requestedHost = options.host ?? config.host
    let handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void =
      startingHandler
    server = createServer((req, res) => handler(req, res))
    const address = await listen(server, requestedPort, requestedHost)
    const actualPort = address.port
    const hostForUrl = address.address.includes(':') ? `[${address.address}]` : address.address
    const url = `http://${hostForUrl}:${actualPort}`

    const token = createLaunchToken()
    const guard = new LocalApiGuard({
      token,
      port: actualPort,
      allowedOrigins: config.allowedOrigins,
      allowFileOrigin: config.allowFileOrigin,
    })

    const serverOptions: LocalServerOptions = {
      config,
      runtime: activeRuntime,
      secrets,
      guard,
      entitlement,
      hub,
      approvals,
      harness: harnessBridge,
      automation,
      browser: browserService,
      workspaceStore,
      pairing,
      settings: settingsStore,
      transcription:
        options.transcription !== undefined
          ? options.transcription
          : config.transcription
            ? new TranscriptionService({
                settings: settingsStore,
                secrets,
                model: config.transcriptionModel,
                timeoutMs: config.transcriptionTimeoutMs,
                now,
                logger,
                ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
              })
            : null,
      recovery,
      startedAt,
      getPort: () => actualPort,
      now,
      logger,
      redactor,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    }
    handler = createRequestHandler(serverOptions)

    lock.setPort(actualPort)
    heartbeat = setInterval(() => {
      try {
        lock.heartbeat(actualPort)
      } catch (error) {
        logger(`lease heartbeat failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }, config.heartbeatIntervalMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()

    const descriptorPath = descriptorPathFor(config)
    if (options.writeDescriptor !== false) {
      writeDescriptor(descriptorPath, {
        url,
        host: address.address,
        port: actualPort,
        token,
        pid: process.pid,
        version: config.version,
        startedAt,
      })
    }

    // A cached plan is refreshed in the background; boot never waits on the
    // network. Offline grace keeps the app usable when the control plane is down.
    void entitlement.refresh().catch(() => undefined)

    // Schedules are checked on a bounded timer; every firing still passes the
    // entitlement gate and creates its work through the durable runner.
    automation.start()

    // HX3/HX4: notify a new ask, then remind and escalate on later ticks. A
    // plain interval is the whole scheduler — the state is durable rows, so a
    // restart simply resumes ticking.
    approvalTick = setInterval(() => {
      if (approvalTicking) return
      approvalTicking = true
      void harnessBridge.approvals
        .tick()
        .catch((error: unknown) => {
          logger(`approval tick failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => {
          approvalTicking = false
        })
    }, config.approvalTickMs)
    if (typeof approvalTick.unref === 'function') approvalTick.unref()

    if (options.autoResume ?? config.autoResume) {
      for (const taskId of recovery.resumable) {
        void activeRuntime.runTask(taskId).catch((error: unknown) => {
          logger(`resume ${taskId} failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
    }

    const close = async (): Promise<void> => {
      if (closed) return
      closed = true
      if (heartbeat !== null) clearInterval(heartbeat)
      if (approvalTick !== null) clearInterval(approvalTick)
      automationService.close()
      await browserService.closeAll()
      approvals.close()
      await harnessBridge.close()
      hub.close()
      await new Promise<void>((resolve) => {
        if (server === null) return resolve()
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
      if (options.writeDescriptor !== false) {
        try {
          rmSync(descriptorPath, { force: true })
        } catch {
          // Removing a stale descriptor is best-effort.
        }
      }
      lock.release()
      settingsStore.close()
      if (ownsRuntime) await activeRuntime.close()
    }

    return {
      url,
      port: actualPort,
      token,
      config,
      runtime: activeRuntime,
      entitlement,
      guard,
      hub,
      approvals,
      harness: harnessBridge,
      automation,
      browser: browserService,
      recovery,
      descriptorPath,
      startedAt,
      close,
    }
  } catch (error) {
    if (heartbeat !== null) clearInterval(heartbeat)
    if (approvalTick !== null) clearInterval(approvalTick)
    automation?.close()
    await browser?.closeAll()
    approvals.close()
    if (server !== null) {
      await new Promise<void>((resolve) => {
        server?.close(() => resolve())
        server?.closeAllConnections?.()
      })
    }
    if (ownsRuntime && runtime !== undefined) await runtime.close().catch(() => undefined)
    settings?.close()
    lock.release()
    throw error
  }
}
