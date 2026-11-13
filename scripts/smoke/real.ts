#!/usr/bin/env bun
/**
 * Real-model resume smoke (H7/L10): `bun run smoke:real`.
 *
 * One process (this one) owns the temp workspace and drives the loopback API;
 * a child process runs the actual local server, so the parent can SIGKILL it
 * mid-run. The script prints only PASS/FAIL states and the elapsed time. It
 * never prints a `.env` value.
 *
 * Child mode: `bun scripts/smoke/real.ts serve`
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// Relative entrypoints: the repo root has no `node_modules/@h1bot` links, so a
// root-level script cannot use the workspace package names. These are the public
// package entrypoints, not internals.
import type { ModelRef } from '../../packages/contracts/src/index.js'
import {
  DevEnvSecrets,
  createDevEnvRedactor,
  loadDevEnv,
  loadServerConfig,
  providerFromDevEnv,
  startLocalServer,
  type DevEnvSettings,
} from '../../packages/runtime-server/src/index.js'
import { Redactor } from '../../packages/safety/src/index.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const LEASE_TTL_MS = 2_000
const timeoutFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}
const APPROVAL_TIMEOUT_MS = timeoutFromEnv('H1BOT_SMOKE_APPROVAL_TIMEOUT_MS', 180_000)
const DONE_TIMEOUT_MS = timeoutFromEnv('H1BOT_SMOKE_DONE_TIMEOUT_MS', 240_000)
/** Tier 2 (`executes_code`): never auto-allowed, asks for a human. */
const TIER2_COMMAND = `node -e "require('fs').appendFileSync('tier2-once.txt','x')"`
/** Tool names the vendored harness may use for a shell command. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'run_command', 'runcommand', 'terminal', 'command'])

let outputRedactor = new Redactor()

function log(line: string): void {
  // Every line passes through the dev redactor once it exists.
  process.stdout.write(`${outputRedactor.redactText(line)}\n`)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

interface Descriptor {
  readonly url: string
  readonly token: string
  readonly pid: number
}

interface TaskApproval {
  readonly id: string
  readonly requestId: string
  readonly toolCall: { readonly name: string; readonly input: unknown }
  readonly reason: string
  readonly outcome?: string
}

interface TaskView {
  readonly id: string
  readonly state: string
  readonly approvals: readonly TaskApproval[]
  readonly lastError?: { readonly kind: string; readonly code?: string; readonly message: string }
  readonly lease?: { readonly owner: string; readonly expiresAt: number; readonly heartbeatAt: number }
}

interface Api {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  put<T>(path: string, body?: unknown): Promise<T>
}

function makeApi(url: string, token: string): Api {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const payload = body === undefined && method !== 'GET' ? {} : body
    const response = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`${method} ${path} -> ${response.status}: ${text}`)
    }
    return JSON.parse(text) as T
  }
  return {
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    put: (path, body) => call('PUT', path, body),
  }
}

async function waitFor<T>(
  label: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError = ''
  while (Date.now() < deadline) {
    try {
      const value = await read()
      if (done(value)) return value
    } catch (error) {
      lastError = errorText(error)
    }
    await sleep(250)
  }
  throw new Error(`${label} timed out${lastError === '' ? '' : `: ${lastError}`}`)
}

function readDescriptor(path: string): Descriptor | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<Descriptor>
    if (typeof parsed.url !== 'string' || typeof parsed.token !== 'string') return null
    return { url: parsed.url, token: parsed.token, pid: typeof parsed.pid === 'number' ? parsed.pid : 0 }
  } catch {
    return null
  }
}

interface ChildHandle {
  readonly child: ChildProcess
  readonly output: { text: string }
}

function spawnServer(env: NodeJS.ProcessEnv): ChildHandle {
  const output = { text: '' }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout?.on('data', (chunk: Buffer | string) => {
    output.text += String(chunk)
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    output.text += String(chunk)
  })
  return { child, output }
}

async function waitForServer(
  handle: ChildHandle,
  descriptorPath: string,
  timeoutMs = 30_000,
): Promise<Descriptor> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
      throw new Error(`server exited before it wrote a descriptor:\n${handle.output.text.slice(-2000)}`)
    }
    const descriptor = readDescriptor(descriptorPath)
    if (descriptor !== null) return descriptor
    await sleep(100)
  }
  throw new Error(`server did not answer within ${timeoutMs}ms:\n${handle.output.text.slice(-2000)}`)
}

async function killMidRun(handle: ChildHandle): Promise<void> {
  const pid = handle.child.pid
  if (pid === undefined) throw new Error('server child has no pid')
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  await new Promise<void>((done) => {
    if (handle.child.exitCode !== null || handle.child.signalCode !== null) return done()
    const timer = setTimeout(() => {
      try {
        handle.child.kill('SIGKILL')
      } catch {
        // already gone
      }
      done()
    }, 5_000)
    handle.child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
  })
}

async function stopGracefully(handle: ChildHandle | null): Promise<void> {
  if (handle === null) return
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) return
  try {
    handle.child.kill('SIGTERM')
  } catch {
    // already gone
  }
  await new Promise<void>((done) => {
    const timer = setTimeout(() => {
      try {
        handle.child.kill('SIGKILL')
      } catch {
        // already gone
      }
      done()
    }, 5_000)
    handle.child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
  })
}

function pendingApproval(task: TaskView): TaskApproval | null {
  for (const approval of task.approvals) {
    if (approval.outcome === undefined) return approval
  }
  return null
}

async function waitForApproval(api: Api, taskId: string): Promise<TaskApproval> {
  let task: TaskView
  try {
    task = await waitFor(
      'waiting_approval',
      () => api.get<TaskView>(`/api/tasks/${taskId}`),
      (value) => value.state === 'waiting_approval' && pendingApproval(value) !== null,
      APPROVAL_TIMEOUT_MS,
    )
  } catch (error) {
    const view = await api.get<TaskView>(`/api/tasks/${taskId}`).catch(() => null)
    const state = view === null ? 'unreadable' : view.state
    const approvals = view === null ? 0 : view.approvals.length
    const lastError =
      view?.lastError === undefined
        ? ''
        : `, last error: [${view.lastError.kind}/${view.lastError.code ?? ''}] ${view.lastError.message}`
    let trail = ''
    try {
      const events = await api.get<Array<{ type: string; payload?: Record<string, unknown> }>>(
        `/api/tasks/${taskId}/events`,
      )
      const interesting = events.filter(
        (event) => event.type === 'diagnostic' || event.type === 'harness.event',
      )
      if (interesting.length > 0) {
        trail = `, tail: ${JSON.stringify(interesting.slice(-3))}`
      }
    } catch {
      // The event history is best-effort debugging; never fail here.
    }
    throw new Error(
      `${errorText(error)} (task state: ${state}, approvals: ${approvals}${lastError}${trail})`,
      { cause: error },
    )
  }
  const request = pendingApproval(task)
  if (request === null) throw new Error('approval disappeared before it could be decided')
  return request
}

async function approve(api: Api, taskId: string, requestId: string): Promise<void> {
  await api.post(`/api/tasks/${taskId}/approvals/${requestId}`, { outcome: 'approved' })
}

function writeSmokeEntitlement(path: string): void {
  const now = Date.now()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      accountId: 'acct_smoke',
      entitlement: {
        accountId: 'acct_smoke',
        plan: 'monthly',
        status: 'active',
        botLimit: 5,
        botsUsed: 0,
        deviceLimit: 3,
        trialEndsAt: now - 86_400_000,
        periodEndsAt: now + 3_600_000,
        features: { automation: true, integrations: true },
        updatedAt: now,
      },
      account: { email: 'smoke@localhost', name: 'Smoke' },
      devices: 1,
      fetchedAt: now,
    }),
    { mode: 0o600 },
  )
}

/**
 * Every literal that must never reach the child logs: the key, the base URL
 * and any credential fragment inside it. Values shorter than 4 characters are
 * skipped so a trivial username cannot make the check flaky. Values come from
 * the secret source itself, never from a guess.
 */
function forbiddenValues(settings: DevEnvSettings): string[] {
  const values = new DevEnvSecrets(settings)
    .redactionValues()
    .map((item) => item.value)
    .filter((value) => value.length >= 4)
  return [...new Set(values)]
}

/** Child mode: own the loopback server until the parent kills it. */
async function serve(): Promise<void> {
  const env = process.env
  const config = loadServerConfig(env)
  writeSmokeEntitlement(config.entitlementCachePath)

  const dev = loadDevEnv({ env })
  const mapped = providerFromDevEnv(dev)
  const secrets = new DevEnvSecrets(dev)
  const redactor = createDevEnvRedactor(dev)
  // Any later startup failure must go through this redactor.
  outputRedactor = redactor

  // Let the server own the permission engine and approval broker; it only
  // needs the provider spec so the default harness can resolve the model.
  const handle = await startLocalServer({
    config,
    env,
    secrets,
    providers: [mapped.provider],
    redactor,
    logger: (line) => console.error(`[h1bot] ${line}`),
  })

  const stop = async (): Promise<void> => {
    try {
      await handle.close()
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGTERM', () => void stop())
  process.on('SIGINT', () => void stop())
  setInterval(() => undefined, 1 << 30)
}

interface SmokePaths {
  readonly root: string
  readonly dataDir: string
  /** The folder the bot is bound to; the task must write here. */
  readonly workspaceDir: string
  /** The sandbox root for bots without a folder of their own. */
  readonly workspaceRoot: string
  readonly descriptorPath: string
  readonly envFile: string
}

function makePaths(envFile: string): SmokePaths {
  const root = mkdtempSync(join(tmpdir(), 'h1bot-smoke-'))
  const dataDir = join(root, 'data')
  const workspaceDir = join(root, 'workspace')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  return {
    root,
    dataDir,
    workspaceDir,
    workspaceRoot: join(root, 'workspaces'),
    descriptorPath: join(dataDir, 'local-server.json'),
    envFile,
  }
}

function childEnv(paths: SmokePaths): NodeJS.ProcessEnv {
  return {
    ...process.env,
    H1BOT_DEV_ENV: '1',
    H1BOT_DEV_ENV_FILE: paths.envFile,
    H1BOT_DATA_DIR: paths.dataDir,
    H1BOT_DB_PATH: join(paths.dataDir, 'h1bot.db'),
    H1BOT_SNAPSHOT_DIR: join(paths.dataDir, 'snapshots'),
    H1BOT_WORKSPACE_ROOT: paths.workspaceRoot,
    H1BOT_LOCK_PATH: join(paths.dataDir, 'local-server.lock'),
    H1BOT_DESCRIPTOR_PATH: paths.descriptorPath,
    H1BOT_ENTITLEMENT_CACHE: join(paths.dataDir, 'entitlement-cache.json'),
    H1BOT_LOCAL_PORT: '0',
    H1BOT_LOCAL_HOST: '127.0.0.1',
    H1BOT_LEASE_TTL_MS: String(LEASE_TTL_MS),
    H1BOT_HEARTBEAT_MS: '500',
    H1BOT_AUTO_RESUME: 'true',
    NODE_ENV: 'development',
  }
}

interface Diagnostics {
  readonly recovery: {
    readonly reclaimed: readonly string[]
    readonly resumable: readonly string[]
    readonly waitingApproval: readonly string[]
  }
}

function onlyPending(view: TaskView): boolean {
  return view.approvals.length === 1 && pendingApproval(view) !== null
}

async function run(): Promise<void> {
  const envFile = process.env.H1BOT_DEV_ENV_FILE ?? join(REPO_ROOT, '.env')
  const parentEnv = { ...process.env, H1BOT_DEV_ENV: '1' }
  const dev = loadDevEnv({ env: parentEnv, path: envFile })
  outputRedactor = createDevEnvRedactor(dev)
  const mapped = providerFromDevEnv(dev)
  const paths = makePaths(envFile)
  const startedAt = Date.now()

  let first: ChildHandle | null = null
  let second: ChildHandle | null = null
  let keep = process.env.H1BOT_SMOKE_KEEP === '1'

  try {
    first = spawnServer(childEnv(paths))
    const descriptor = await waitForServer(first, paths.descriptorPath)
    const api = makeApi(descriptor.url, descriptor.token)

    // L10: a bot created with a folder is bound to it. This is the folder the
    // task must write in; the app-data sandbox is only for bots without one.
    const bot = await api.post<{ id: string; workspaceDir: string }>('/api/bots', {
      name: 'L10 smoke',
      permissionLevel: 'restricted_shell',
      workspaceDir: paths.workspaceDir,
      model: mapped.modelRef as ModelRef,
      instructions:
        'You are running an automated smoke test. Use the tools you are given. Do not ask questions.',
    })
    const boundFolder = resolve(bot.workspaceDir) === resolve(paths.workspaceDir)

    const task = await api.post<{ id: string }>('/api/tasks', {
      botId: bot.id,
      goal: 'Complete both todos in order, using the tools.',
      instructions:
        'Each todo is one step. For the first todo run the shell tool exactly once with the command given, then reply DONE. For the second todo use the write tool, then reply DONE. Never use shell redirection, pipes or other metacharacters.',
      todos: [
        {
          title: `First todo: use the shell tool to run exactly this command in the workspace: ${TIER2_COMMAND} — then reply DONE.`,
        },
        {
          title:
            'Second todo: use the write tool to create report.md in the workspace with the exact text `H1BOT smoke passed`. Then reply DONE.',
        },
      ],
    })
    await api.post(`/api/tasks/${task.id}/start`)

    // A tier-2 action asks. Exactly one request is open, and it is never
    // answered in this process: the child is killed while the ask is pending.
    const firstAsk = await waitForApproval(api, task.id)
    const beforeKill = await api.get<TaskView>(`/api/tasks/${task.id}`)
    const askedOnce =
      onlyPending(beforeKill) &&
      beforeKill.approvals.length === 1 &&
      SHELL_TOOLS.has(firstAsk.toolCall.name.trim().toLowerCase())
    await sleep(250)
    await killMidRun(first)

    // Give the dead lease time to expire; the runtime reclaims it on boot.
    await sleep(LEASE_TTL_MS + 750)
    rmSync(paths.descriptorPath, { force: true })

    second = spawnServer(childEnv(paths))
    const descriptor2 = await waitForServer(second, paths.descriptorPath)
    const api2 = makeApi(descriptor2.url, descriptor2.token)

    // The ask was in memory, but the pause was durable. A restarted server
    // reports the task as waiting for approval, not as running.
    const diagnostics = await api2.get<Diagnostics>('/api/diagnostics')
    const parked = diagnostics.recovery.waitingApproval.includes(task.id)

    await api2.post(`/api/tasks/${task.id}/resume`)

    // The old promise died with the process, so the step runs again and asks
    // again. Answer that one and verify it ran exactly once.
    const secondAsk = await waitForApproval(api2, task.id)
    const freshAsk = secondAsk.requestId !== firstAsk.requestId
    const resumedView = await api2.get<TaskView>(`/api/tasks/${task.id}`)
    const askedAgainOnce = onlyPending(resumedView)
    // The dead child's lease cannot block the resume: the new process owns it.
    const leaseOwner = resumedView.lease?.owner ?? ''
    const staleLeaseTakenOver =
      leaseOwner !== '' && !leaseOwner.includes(`:${descriptor.pid}:`)
    await approve(api2, task.id, secondAsk.requestId)

    const done = await waitFor(
      'done',
      () => api2.get<TaskView>(`/api/tasks/${task.id}`),
      (value) => value.state === 'done' || value.state === 'failed' || value.state === 'cancelled',
      DONE_TIMEOUT_MS,
    )

    const events = await api2.get<Array<{ type: string; payload?: { resumed?: boolean } }>>(
      `/api/tasks/${task.id}/events`,
    )
    const resumedStep = events.some(
      (event) => event.type === 'step.start' && event.payload?.resumed === true,
    )

    // Exactly one execution: the marker is appended once, by the approved call.
    const markerPath = join(paths.workspaceDir, 'tier2-once.txt')
    const marker = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : ''
    const executedOnce = marker === 'x'
    const reportWritten = existsSync(join(paths.workspaceDir, 'report.md'))
    // Bound bot: no managed sandbox folder was created for it.
    const noSandbox = !existsSync(join(paths.workspaceRoot, bot.id))

    // Draft and wait: even a tier-0 workspace command must ask a human.
    await api2.put('/api/harness/autonomy', { botId: bot.id, autonomy: 'draft_and_wait' })
    const draft = await api2.post<{ id: string }>('/api/tasks', {
      botId: bot.id,
      goal: 'Draft and wait: a workspace command still needs a human.',
      instructions:
        'Call the shell tool immediately with the command in the todo. Do not read, list or inspect anything first.',
      todos: [
        {
          title:
            'Use the shell tool to run exactly `mkdir smoke-draft` in the workspace. Then reply DONE.',
        },
      ],
    })
    await api2.post(`/api/tasks/${draft.id}/start`)

    let draftAsk: TaskApproval | null = null
    const draftDeadline = Date.now() + APPROVAL_TIMEOUT_MS
    while (draftAsk === null && Date.now() < draftDeadline) {
      const view = await api2.get<TaskView>(`/api/tasks/${draft.id}`)
      if (view.state !== 'queued' && view.state !== 'running' && view.state !== 'waiting_approval') {
        break
      }
      const pending = pendingApproval(view)
      if (pending !== null) {
        if (SHELL_TOOLS.has(pending.toolCall.name.trim().toLowerCase())) {
          draftAsk = pending
        } else {
          // Under draft_and_wait even a read asks. Answer the read so the run
          // reaches the workspace command this leg is about.
          await approve(api2, draft.id, pending.requestId)
        }
      }
      if (draftAsk === null) await sleep(250)
    }
    const draftInput = draftAsk === null ? '' : JSON.stringify(draftAsk.toolCall.input)
    const draftAsks = draftAsk !== null
    const draftCommand = draftInput.includes('mkdir') && draftInput.includes('smoke-draft')
    await api2.post(`/api/tasks/${draft.id}/cancel`)
    const cancelled = await waitFor(
      'draft cancelled',
      () => api2.get<TaskView>(`/api/tasks/${draft.id}`),
      (value) => value.state === 'cancelled',
      30_000,
    )

    const childLogs = `${first.output.text}${second.output.text}`
    const leaked = forbiddenValues(dev).filter((value) => childLogs.includes(value))
    const logsClean = leaked.length === 0

    const checks: ReadonlyArray<readonly [string, boolean]> = [
      ['bound folder', boundFolder],
      ['approval asked once', askedOnce],
      ['parked when killed', parked],
      ['stale lease taken over', staleLeaseTakenOver],
      ['fresh approval after restart', freshAsk],
      ['approval asked once again', askedAgainOnce],
      ['resumed step', resumedStep],
      ['done', done.state === 'done'],
      ['executed once', executedOnce],
      ['report.md in bound folder', reportWritten],
      ['no sandbox for bound bot', noSandbox],
      ['draft waits', draftAsks],
      ['draft command', draftCommand],
      ['draft cancelled', cancelled.state === 'cancelled'],
      ['logs clean', logsClean],
    ]
    for (const [name, ok] of checks) log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
    log(`elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)

    const passed = checks.every(([, ok]) => ok)
    log(`RESULT: ${passed ? 'PASS' : 'FAIL'}`)
    if (passed) keep = false
    process.exitCode = passed ? 0 : 1
  } catch (error) {
    // The redacted server output is the only place a provider failure shows up.
    const tail = [first, second]
      .filter((handle): handle is ChildHandle => handle !== null)
      .map((handle) => handle.output.text)
      .join('')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .slice(-30)
      .join('\n')
    if (tail !== '') log(`server output (tail):\n${tail}`)
    throw error
  } finally {
    await stopGracefully(second)
    await stopGracefully(first)
    if (keep) {
      log(`kept: ${paths.root}`)
    } else {
      rmSync(paths.root, { recursive: true, force: true })
    }
  }
}

const isServe = process.argv[2] === 'serve'
if (isServe) {
  serve().catch((error: unknown) => {
    // `serve` installs the dev redactor before anything that can fail.
    log(`smoke server failed: ${errorText(error)}`)
    process.exit(1)
  })
} else {
  run().catch((error: unknown) => {
    log(`smoke failed: ${errorText(error)}`)
    process.exitCode = 1
  })
}
