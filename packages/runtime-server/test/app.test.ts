import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ApprovalService,
  DurableApprovalStore,
  DurableRuntime,
  approvalDatabase,
} from '@h1bot/runtime'
import { InMemorySecretStore } from '@h1bot/safety'
import {
  InstanceLockedError,
  loadServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ServerConfig,
} from '../src/index.js'
import { AllowPermission, FakeHarness, waitFor, writeEntitlementCache, testEntitlement } from './helpers.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-app-'))
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  )
  return dir
}

function configFor(dir: string, env: Record<string, string> = {}): ServerConfig {
  return loadServerConfig({
    H1BOT_DATA_DIR: dir,
    H1BOT_DB_PATH: ':memory:',
    H1BOT_SNAPSHOT_DIR: join(dir, 'snapshots'),
    H1BOT_WORKSPACE_ROOT: join(dir, 'workspaces'),
    H1BOT_LOCK_PATH: join(dir, 'local-server.lock'),
    H1BOT_DESCRIPTOR_PATH: join(dir, 'local-server.json'),
    H1BOT_ENTITLEMENT_CACHE: join(dir, 'entitlement-cache.json'),
    H1BOT_LOCAL_PORT: '0',
    H1BOT_LOCAL_HOST: '127.0.0.1',
    H1BOT_AUTO_RESUME: 'false',
    ...env,
  })
}

interface Harness {
  readonly handle: LocalServerHandle
  readonly runtime: DurableRuntime
}

async function boot(
  dir: string,
  options: {
    config?: ServerConfig
    autoResume?: boolean
    runtime?: DurableRuntime
    writeDescriptor?: boolean
  } = {},
): Promise<Harness> {
  const config = options.config ?? configFor(dir)
  mkdirSync(config.workspaceRoot, { recursive: true })
  writeEntitlementCache(config.entitlementCachePath, testEntitlement({}, Date.now()))
  const secrets = new InMemorySecretStore()
  const harness = new FakeHarness()
  const permission = new AllowPermission()
  const runtime =
    options.runtime ??
    (await DurableRuntime.open({
      dbPath: config.dbPath,
      harness,
      permission,
      secrets,
      snapshotDir: config.snapshotDir,
    }))
  if (options.runtime === undefined) {
    // Owned by this helper, not by the server.
    cleanups.push(() => runtime.close())
  }
  const handle = await startLocalServer({
    config,
    secrets,
    harness,
    permission,
    runtime,
    autoResume: options.autoResume ?? false,
    logger: () => undefined,
    ...(options.writeDescriptor === undefined ? {} : { writeDescriptor: options.writeDescriptor }),
  })
  cleanups.push(() => handle.close())
  return { handle, runtime }
}

describe('server lifecycle (R11-R13, V1-V3)', () => {
  test('publishes a descriptor, renews the lease and cleans both up on close', async () => {
    const dir = tempDir()
    const config = configFor(dir)
    const { handle } = await boot(dir, { config, writeDescriptor: true })

    const descriptorPath = config.descriptorPath
    expect(existsSync(descriptorPath)).toBe(true)
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8')) as Record<string, unknown>
    expect(descriptor).toMatchObject({
      url: handle.url,
      host: '127.0.0.1',
      port: handle.port,
      token: handle.token,
      pid: process.pid,
      version: config.version,
    })

    const lock = JSON.parse(readFileSync(config.lockPath, 'utf8')) as Record<string, unknown>
    expect(lock.port).toBe(handle.port)
    expect(lock.pid).toBe(process.pid)
    expect(Number(lock.expiresAt)).toBeGreaterThan(Date.now() - 60_000)
    expect(JSON.stringify(lock)).not.toContain(handle.token)

    await handle.close()
    expect(existsSync(descriptorPath)).toBe(false)
    expect(existsSync(config.lockPath)).toBe(false)
    // Closing twice is safe.
    await handle.close()
  })

  test('refuses a second instance on the same data directory', async () => {
    const dir = tempDir()
    const config = configFor(dir)
    await boot(dir, { config })

    const secrets = new InMemorySecretStore()
    const harness = new FakeHarness()
    const permission = new AllowPermission()
    const runtime = await DurableRuntime.open({
      dbPath: ':memory:',
      harness,
      permission,
      secrets,
      snapshotDir: config.snapshotDir,
    })
    cleanups.push(() => runtime.close())
    let error: unknown
    try {
      await startLocalServer({
        config,
        secrets,
        harness,
        permission,
        runtime,
        logger: () => undefined,
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(InstanceLockedError)
  })

  test('takes over a stale lock left by a crashed process', async () => {
    const dir = tempDir()
    const config = configFor(dir)
    writeFileSync(
      config.lockPath,
      JSON.stringify({
        pid: 999_999,
        host: hostname(),
        startedAt: 1,
        heartbeatAt: 1,
        expiresAt: Date.now() - 60_000,
        version: '0.0.0',
        port: null,
      }),
    )
    const { handle } = await boot(dir, { config })
    const lock = JSON.parse(readFileSync(config.lockPath, 'utf8')) as Record<string, unknown>
    expect(lock.pid).toBe(process.pid)
    expect(lock.port).toBe(handle.port)
  })

  test('recovers queued work and resumes it when configured', async () => {
    const dir = tempDir()
    const config = configFor(dir)
    const secrets = new InMemorySecretStore()
    const harness = new FakeHarness()
    const permission = new AllowPermission()
    const runtime = await DurableRuntime.open({
      dbPath: ':memory:',
      harness,
      permission,
      secrets,
      snapshotDir: config.snapshotDir,
    })
    cleanups.push(() => runtime.close())

    const bot = await runtime.createBot({
      name: 'Interrupted',
      model: { provider: 'openai-compatible', model: 'test-model' },
    })
    const task = await runtime.createTask({
      botId: bot.id,
      goal: 'Finish after boot',
      workspaceDir: config.workspaceRoot,
      permissionLevel: 'workspace_write',
      model: bot.model,
    })

    const { handle } = await boot(dir, { config, runtime, autoResume: true })
    expect(handle.recovery.resumable).toContain(task.id)

    const finished = await waitFor(
      () => runtime.getTask(task.id),
      (current) => current?.state === 'done',
    )
    expect(finished?.state).toBe('done')
    const report = await handle.entitlement.snapshot()
    expect(report.accountId).toBe('acct_test')
  })

  test('reports tasks waiting for approval without resuming them', async () => {
    const dir = tempDir()
    const config = configFor(dir)
    const secrets = new InMemorySecretStore()
    const runtime = await DurableRuntime.open({
      dbPath: ':memory:',
      harness: new FakeHarness(),
      permission: new AllowPermission(),
      secrets,
      snapshotDir: config.snapshotDir,
    })
    cleanups.push(() => runtime.close())

    const bot = await runtime.createBot({
      name: 'Waiting',
      model: { provider: 'openai-compatible', model: 'test-model' },
    })
    const task = await runtime.createTask({
      botId: bot.id,
      goal: 'Wait for a person',
      workspaceDir: config.workspaceRoot,
      permissionLevel: 'workspace_write',
      model: bot.model,
    })
    await runtime.transition(task.id, 'running')
    // A waiting task is only reported as waiting when a durable request backs
    // the pause; the in-memory gate dies with the process (S10 D2).
    const db = approvalDatabase(runtime.database)
    const store = new DurableApprovalStore({ db, signingKey: 'runtime-server-test-key' })
    const service = new ApprovalService({ store, db })
    const request = await service.request({
      taskId: task.id,
      botId: bot.id,
      runId: `${task.id}:1`,
      stepId: 'step-1',
      tool: 'shell',
      args: { cmd: 'ls' },
      argsHash: 'waiting-args-hash',
      tier: 'tier2',
      riskSummary: 'reads the workspace',
      proposedOutcome: 'Run shell with ls',
      reason: 'needs a human',
    })
    service.pause(task.id, request.id, 'needs a human')
    await runtime.transition(task.id, 'waiting_approval')

    const { handle } = await boot(dir, { config, runtime, autoResume: true })
    expect(handle.recovery.waitingApproval).toContain(task.id)
    expect(handle.recovery.resumable).not.toContain(task.id)
    expect((await runtime.getTask(task.id))?.state).toBe('waiting_approval')
  })

  test('creates a missing workspace root before any bounded workspace is built', async () => {
    const dir = tempDir()
    const root = join(dir, 'nested', 'workspaces')
    const config = configFor(dir, { H1BOT_WORKSPACE_ROOT: root })
    expect(existsSync(root)).toBe(false)

    // Deliberately bypass `boot`, which pre-creates the folder for other tests.
    const handle = await startLocalServer({
      config,
      secrets: new InMemorySecretStore(),
      harness: new FakeHarness(),
      permission: new AllowPermission(),
      writeDescriptor: false,
      logger: () => undefined,
    })
    cleanups.push(() => handle.close())

    expect(existsSync(root)).toBe(true)
  })

  test('fails with a clear error when the workspace root cannot be created', async () => {
    const dir = tempDir()
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'not a folder')
    const config = configFor(dir, { H1BOT_WORKSPACE_ROOT: join(blocker, 'workspaces') })

    await expect(
      startLocalServer({
        config,
        secrets: new InMemorySecretStore(),
        harness: new FakeHarness(),
        permission: new AllowPermission(),
        writeDescriptor: false,
        logger: () => undefined,
      }),
    ).rejects.toThrow(/workspace root could not be created/)
  })

  test('can own the runtime itself and closes it on shutdown', async () => {
    const dir = tempDir()
    const config = configFor(dir, { H1BOT_DB_PATH: ':memory:' })
    writeEntitlementCache(config.entitlementCachePath, testEntitlement({}, Date.now()))
    const secrets = new InMemorySecretStore()
    const handle = await startLocalServer({
      config,
      secrets,
      harness: new FakeHarness(),
      permission: new AllowPermission(),
      writeDescriptor: false,
      logger: () => undefined,
    })
    cleanups.push(() => handle.close())

    const bot = await handle.runtime.createBot({
      name: 'Owned',
      model: { provider: 'openai-compatible', model: 'test-model' },
    })
    expect(bot.name).toBe('Owned')

    await handle.close()
    expect(existsSync(config.lockPath)).toBe(false)
    await expect(
      handle.runtime.createBot({
        name: 'After close',
        model: { provider: 'openai-compatible', model: 'test-model' },
      }),
    ).rejects.toThrow()
  })
})

describe('configuration', () => {
  test('refuses a non-loopback bind address and a relative database path', () => {
    expect(() => loadServerConfig({ H1BOT_LOCAL_HOST: '0.0.0.0' })).toThrow()
    expect(() => loadServerConfig({ H1BOT_LOCAL_HOST: '192.168.1.10' })).toThrow()
    expect(() => loadServerConfig({ H1BOT_DB_PATH: 'relative.db' })).toThrow()
  })

  test('derives links from one configured website and trims a trailing slash', () => {
    const config = loadServerConfig({
      H1BOT_WEBSITE_URL: 'https://example.test/',
      H1BOT_ALLOWED_ORIGINS: 'http://localhost:1234, h1bot://app',
    })
    expect(config.websiteUrl).toBe('https://example.test')
    expect(config.allowedOrigins).toContain('http://localhost:1234')
    expect(config.allowedOrigins).toContain('h1bot://app')
    expect(config.allowFileOrigin).toBe(true)
    expect(config.port).toBe(0)
    expect(config.host).toBe('127.0.0.1')
  })
})
