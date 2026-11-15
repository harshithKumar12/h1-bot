import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

/**
 * Supervisor for the local runtime server (S9).
 *
 * The server is a child process (`resources/runtime/h1bot-runtime.exe`) rather
 * than an in-process module: the vendored harness needs the Bun runtime, while
 * Electron's main process is Node. `docs/release/RELEASE.md` records the
 * decision and its cost.
 *
 * What this module owns:
 * - spawn with a curated environment (never the whole parent environment);
 * - wait for the one-line `{"type":"ready",…}` handshake, then read the
 *   descriptor the server wrote and hand the shell `{url, token}`;
 * - restart the server after an unexpected exit, with backoff;
 * - stop it on quit: a polite `shutdown` on stdin, then a kill;
 * - stale recovery: a descriptor left by a dead process is removed so the next
 *   launch cannot adopt a server that is not there.
 *
 * The token lives in this object and the descriptor file only: it is never
 * logged (log lines are redacted against it) and never placed in a URL.
 */

export interface ServerTarget {
  readonly url: string
  readonly token: string
}

export interface ServerDescriptor extends ServerTarget {
  readonly host: string
  readonly port: number
  readonly pid: number
  readonly version: string
  readonly startedAt: number
}

/** The subset of `ChildProcess` the supervisor drives, so tests can fake it. */
export interface RuntimeChild {
  readonly pid?: number | undefined
  readonly stdin: { write(chunk: string): unknown; end(): unknown } | null
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

export interface RuntimeServerDeps {
  readonly spawn?: (command: string, args: readonly string[], options: Record<string, unknown>) => RuntimeChild
  readonly fetchImpl?: typeof fetch
  readonly sleep?: (ms: number) => Promise<void>
  readonly isAlive?: (pid: number) => boolean
  readonly now?: () => number
  readonly env?: Record<string, string | undefined>
}

export interface RuntimeServerOptions {
  /** Directory holding `h1bot-runtime.exe`, `server.js` and `manifest.json`. */
  readonly runtimeRoot: string
  /** Per-user data directory (descriptor, SQLite, snapshots). */
  readonly dataDir: string
  readonly version: string
  /** True for an installed build; passed through as `H1BOT_PACKAGED=1`. */
  readonly packaged: boolean
  readonly controlPlaneUrl?: string | null
  readonly websiteUrl?: string | null
  /**
   * Built renderer directory. The sidecar serves it on `/` so the window and the
   * API share an origin; omitted when there is no UI to serve.
   */
  readonly rendererDir?: string | null
  readonly allowedOrigins?: readonly string[]
  readonly logger?: (line: string) => void
  /** Called when the running server exits, before any restart attempt. */
  readonly onStopped?: (info: { readonly willRestart: boolean }) => void
  /** Called with the new target after a crash restart. */
  readonly onRestart?: (target: ServerTarget) => void
  /** Called once when recovery gives up; the shell then shows the error screen. */
  readonly onFatal?: (error: Error) => void
  readonly readyTimeoutMs?: number
  /** Delay before each restart attempt, in order. */
  readonly backoffMs?: readonly number[]
  readonly deps?: RuntimeServerDeps
}

export class RuntimeServerError extends Error {
  readonly log: string

  constructor(message: string, log: string) {
    super(message)
    this.name = 'RuntimeServerError'
    this.log = log
  }
}

const DEFAULT_BACKOFF_MS = [250, 500, 1_000, 2_000, 4_000, 8_000] as const
const DEFAULT_READY_TIMEOUT_MS = 30_000
const LOG_LINES = 200
const ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'COMSPEC',
] as const

/** Strict read of the descriptor the server writes (mode 0600). */
export function readServerDescriptor(file: string): ServerDescriptor | null {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.url !== 'string' || typeof record.token !== 'string') return null
  if (record.token.length < 16) return null
  if (typeof record.host !== 'string' || typeof record.port !== 'number') return null
  const url = parseLoopbackUrl(record.url)
  if (url === null) return null
  return {
    url: record.url.replace(/\/+$/, ''),
    token: record.token,
    host: record.host,
    port: record.port,
    pid: typeof record.pid === 'number' ? record.pid : 0,
    version: typeof record.version === 'string' ? record.version : '0.0.0',
    startedAt: typeof record.startedAt === 'number' ? record.startedAt : 0,
  }
}

function parseLoopbackUrl(value: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:') return null
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return null
  return parsed
}

function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

interface ReadyLine {
  readonly type: 'ready' | 'failed'
  readonly message?: string
}

function decodeLine(line: string): ReadyLine | null {
  if (!line.startsWith('{')) return null
  try {
    const parsed = JSON.parse(line) as ReadyLine
    if (parsed?.type === 'ready' || parsed?.type === 'failed') return parsed
  } catch {
    // Not one of ours; the server logs human text on stderr only.
  }
  return null
}

export class RuntimeServer {
  private readonly options: RuntimeServerOptions
  private readonly descriptorPath: string
  private readonly deps: Required<Pick<RuntimeServerDeps, 'spawn' | 'fetchImpl' | 'sleep' | 'isAlive' | 'now'>> &
    Pick<RuntimeServerDeps, 'env'>
  private child: RuntimeChild | null = null
  private target: ServerTarget | null = null
  private stopping = false
  private starting: Promise<ServerTarget> | null = null
  private manualRestart: Promise<ServerTarget> | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private restartAttempt = 0
  /** Bumped by `stop()` so callbacks scheduled before it cannot start a server. */
  private generation = 0
  private readonly lines: string[] = []
  private logText = ''

  constructor(options: RuntimeServerOptions) {
    this.options = options
    this.descriptorPath = path.join(options.dataDir, 'local-server.json')
    this.deps = {
      spawn:
        options.deps?.spawn ??
        ((command, args, spawnOptions) =>
          spawn(command, [...args], spawnOptions as Parameters<typeof spawn>[2]) as unknown as RuntimeChild),
      fetchImpl: options.deps?.fetchImpl ?? ((input, init) => fetch(input, init)),
      sleep: options.deps?.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
      isAlive: options.deps?.isAlive ?? defaultIsAlive,
      now: options.deps?.now ?? (() => Date.now()),
      ...(options.deps?.env === undefined ? {} : { env: options.deps.env }),
    }
  }

  /** The running server, or null before the first ready / after a fatal stop. */
  get server(): ServerTarget | null {
    return this.target
  }

  /** Recent stderr, for the startup-error screen and diagnostics export. */
  get log(): string {
    return this.logText
  }

  /** Pid of the running sidecar, for the diagnostics bundle. */
  get pid(): number | null {
    return this.child?.pid ?? null
  }

  get descriptorFile(): string {
    return this.descriptorPath
  }

  get attempts(): number {
    return this.restartAttempt
  }

  /**
   * Start the sidecar and resolve once it is listening. Rejects with
   * `RuntimeServerError` (carrying the log) when every backoff attempt fails.
   */
  start(): Promise<ServerTarget> {
    if (this.starting !== null) return this.starting
    this.stopping = false
    this.starting = this.launchWithRetry()
    return this.starting
  }

  /**
   * Stop whatever is running and launch a fresh server (the Retry action, and
   * a recovery path that does not depend on the supervisor's crash timer).
   * Concurrent calls share one attempt.
   *
   * A start that is already in flight — the crash supervisor's own restart, or
   * a second Retry — is joined rather than killed: a server killed while it is
   * still coming up leaves its lease behind, and the replacement then spends
   * its whole backoff losing the race to that stale lock.
   */
  restart(): Promise<ServerTarget> {
    if (this.starting !== null) return this.starting
    if (this.manualRestart !== null) return this.manualRestart
    this.manualRestart = (async () => {
      await this.stop()
      this.restartAttempt = 0
      this.starting = null
      this.stopping = false
      return this.start()
    })().finally(() => {
      this.manualRestart = null
    })
    return this.manualRestart
  }

  private async launchWithRetry(): Promise<ServerTarget> {
    const backoff = this.options.backoffMs ?? DEFAULT_BACKOFF_MS
    this.recoverStaleDescriptor()
    let lastError: Error | null = null
    // `restartAttempt` counts every failed launch since the last success, so a
    // crash restart and a manual Retry share one budget and the same give-up.
    while (this.restartAttempt < backoff.length && !this.stopping) {
      try {
        const target = await this.launch()
        this.restartAttempt = 0
        this.starting = null
        return target
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        const adopted = await this.adoptExisting()
        if (adopted !== null) {
          this.starting = null
          return adopted
        }
        const delay = backoff[this.restartAttempt] ?? 0
        this.restartAttempt += 1
        if (this.restartAttempt < backoff.length) await this.deps.sleep(delay)
      }
    }
    this.starting = null
    const failure = new RuntimeServerError(
      lastError === null ? 'The local server did not start.' : lastError.message,
      this.log,
    )
    // The last stop is final: the window must show Retry, not "restarting".
    this.options.onStopped?.({ willRestart: false })
    this.options.onFatal?.(failure)
    throw failure
  }

  /** One spawn + ready handshake. Throws on exit, `failed` line or timeout. */
  private launch(): Promise<ServerTarget> {
    const entry = path.join(this.options.runtimeRoot, this.manifestEntry())
    const runtime = path.join(this.options.runtimeRoot, this.manifestRuntime())
    if (!existsSync(runtime) || !existsSync(entry)) {
      return Promise.reject(
        new RuntimeServerError(
          `The local server files are missing from ${this.options.runtimeRoot}. Reinstall H1BOT.`,
          this.log,
        ),
      )
    }
    const child = this.deps.spawn(runtime, [entry], {
      cwd: this.options.runtimeRoot,
      env: this.childEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    const readyTimeout = this.options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS

    return new Promise<ServerTarget>((resolve, reject) => {
      let settled = false
      let buffer = ''
      let failure: Error | null = null
      const finish = (error: Error | null, target?: ServerTarget): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error !== null) reject(error)
        else if (target !== undefined) resolve(target)
      }
      const timer = setTimeout(() => {
        finish(new RuntimeServerError('The local server did not report ready in time.', this.log))
        this.killChild(child)
      }, readyTimeout)

      child.stdout?.on('data', (chunk) => {
        buffer += chunk.toString()
        let index = buffer.indexOf('\n')
        while (index !== -1) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          index = buffer.indexOf('\n')
          if (line === '') continue
          const decoded = decodeLine(line)
          if (decoded === null || settled) continue
          if (decoded.type === 'failed') {
            failure = new Error(decoded.message ?? 'The local server failed to start.')
            this.record(`startup failed: ${decoded.message ?? 'unknown error'}`)
            continue
          }
          const descriptor = readServerDescriptor(this.descriptorPath)
          if (descriptor === null) {
            failure = new Error('The local server started but published no descriptor.')
            continue
          }
          if (child.pid !== undefined && descriptor.pid !== child.pid) {
            // A descriptor left behind by an earlier child is not evidence that
            // this one is listening; wait for the descriptor this child writes.
            this.record(`ignoring a descriptor from pid ${descriptor.pid} while waiting for pid ${child.pid}`)
            continue
          }
          const target: ServerTarget = { url: descriptor.url, token: descriptor.token }
          this.target = target
          this.record(`local server ready on port ${descriptor.port} (pid ${descriptor.pid})`)
          finish(null, target)
        }
      })
      child.stderr?.on('data', (chunk) => {
        for (const line of chunk.toString().split(/\r?\n/)) {
          if (line.trim() !== '') this.record(line.trim())
        }
      })
      child.on('error', (error) => {
        this.record(`spawn failed: ${error.message}`)
        finish(new RuntimeServerError('The local server could not be started.', this.log))
      })
      child.on('exit', (code, signal) => {
        this.child = null
        if (!settled) {
          this.record(`local server exited before ready (code ${code ?? 'null'}, signal ${signal ?? 'none'})`)
          finish(failure ?? new RuntimeServerError('The local server exited before it was ready.', this.log))
          return
        }
        this.onUnexpectedExit(code)
      })
    })
  }

  private onUnexpectedExit(code: number | null, signal?: string | null): void {
    if (this.stopping) return
    this.target = null
    this.record(`local server exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})`)
    const backoff = this.options.backoffMs ?? DEFAULT_BACKOFF_MS
    const index = Math.min(this.restartAttempt, backoff.length - 1)
    if (this.restartAttempt >= backoff.length) {
      this.options.onStopped?.({ willRestart: false })
      this.options.onFatal?.(new RuntimeServerError('The local server keeps stopping.', this.log))
      return
    }
    this.options.onStopped?.({ willRestart: true })
    const delay = backoff[index] ?? 0
    this.restartAttempt += 1
    const generation = this.generation
    this.record(`restarting the local server in ${delay} ms`)
    if (this.restartTimer !== null) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping || generation !== this.generation) return
      // Route the crash restart through `start()` so a Retry (or a second
      // crash) joins the attempt instead of stopping a server that is still
      // starting, and so the backoff lives in exactly one place.
      void this.start().then(
        (target) => {
          if (this.stopping || generation !== this.generation) return
          this.restartAttempt = 0
          this.options.onRestart?.(target)
        },
        (error: unknown) => {
          this.record(`restart gave up: ${error instanceof Error ? error.message : String(error)}`)
        },
      )
    }, delay)
    if (typeof (this.restartTimer as { unref?: () => void }).unref === 'function') {
      ;(this.restartTimer as unknown as { unref: () => void }).unref()
    }
  }

  /**
   * A descriptor whose pid is gone can only belong to a crash. Removing it keeps
   * the next launch from adopting a dead server (R12/R13).
   */
  private recoverStaleDescriptor(): void {
    const descriptor = readServerDescriptor(this.descriptorPath)
    if (descriptor === null) {
      if (existsSync(this.descriptorPath)) {
        try {
          rmSync(this.descriptorPath, { force: true })
        } catch {
          // Best effort; the server overwrites it on the next start.
        }
      }
      return
    }
    if (this.deps.isAlive(descriptor.pid)) return
    this.record(`removed a stale descriptor from pid ${descriptor.pid}`)
    try {
      rmSync(this.descriptorPath, { force: true })
    } catch {
      // Best effort.
    }
  }

  /**
   * Another process may already own the lock (a second window, or a server that
   * outlived its window). Adopt it when it answers with the published token.
   */
  private async adoptExisting(): Promise<ServerTarget | null> {
    const descriptor = readServerDescriptor(this.descriptorPath)
    if (descriptor === null) return null
    if (!this.deps.isAlive(descriptor.pid)) return null
    try {
      const response = await this.deps.fetchImpl(`${descriptor.url}/api/health`, {
        headers: { authorization: `Bearer ${descriptor.token}` },
      })
      if (!response.ok) return null
    } catch {
      return null
    }
    this.record(`adopted the running local server on port ${descriptor.port}`)
    this.target = { url: descriptor.url, token: descriptor.token }
    return this.target
  }

  /** Stop the sidecar: polite on stdin, then a kill. Never throws. */
  async stop(): Promise<void> {
    this.stopping = true
    this.generation += 1
    this.starting = null
    if (this.restartTimer !== null) clearTimeout(this.restartTimer)
    this.restartTimer = null
    const child = this.child
    this.child = null
    this.target = null
    if (child === null) return
    try {
      child.stdin?.write('shutdown\n')
      child.stdin?.end()
    } catch {
      // The pipe may already be closed.
    }
    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 3_000)
      child.on('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    if (!exited) this.killChild(child)
  }

  private killChild(child: RuntimeChild): void {
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }

  private manifestEntry(): string {
    const manifest = this.manifest()
    return typeof manifest.entry === 'string' ? manifest.entry : path.join('packages', 'harness-adapter', 'src', 'core', 'server.js')
  }

  private manifestRuntime(): string {
    const manifest = this.manifest()
    return typeof manifest.runtime === 'string' ? manifest.runtime : 'h1bot-runtime.exe'
  }

  private manifest(): Record<string, unknown> {
    try {
      const parsed = JSON.parse(readFileSync(path.join(this.options.runtimeRoot, 'manifest.json'), 'utf8')) as unknown
      return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  /**
   * Only what the server needs: paths, build-time URLs and the packaged marker.
   * Model keys never pass through here; the server reads those from the OS store.
   */
  private childEnv(): Record<string, string> {
    const source = this.deps.env ?? process.env
    const env: Record<string, string> = {}
    for (const name of ENV_ALLOWLIST) {
      const value = source[name]
      if (typeof value === 'string' && value !== '') env[name] = value
    }
    env.H1BOT_DATA_DIR = this.options.dataDir
    env.H1BOT_DESCRIPTOR_PATH = this.descriptorPath
    env.H1BOT_VERSION = this.options.version
    if (this.options.controlPlaneUrl !== null && this.options.controlPlaneUrl !== undefined) {
      env.H1BOT_CONTROL_PLANE_URL = this.options.controlPlaneUrl
    }
    if (this.options.websiteUrl !== null && this.options.websiteUrl !== undefined) {
      env.H1BOT_WEBSITE_URL = this.options.websiteUrl
    }
    if (this.options.rendererDir !== null && this.options.rendererDir !== undefined) {
      env.H1BOT_RENDERER_DIR = this.options.rendererDir
    }
    if (this.options.allowedOrigins !== undefined && this.options.allowedOrigins.length > 0) {
      env.H1BOT_ALLOWED_ORIGINS = this.options.allowedOrigins.join(',')
    }
    if (this.options.packaged) env.H1BOT_PACKAGED = '1'
    return env
  }

  /** Keep the last N lines, redacted against the launch token if one exists. */
  private record(line: string): void {
    const token = this.target?.token
    const safe = token !== undefined && token !== '' ? line.split(token).join('[redacted]') : line
    this.lines.push(safe)
    if (this.lines.length > LOG_LINES) this.lines.shift()
    this.logText = this.lines.join('\n')
    this.options.logger?.(safe)
  }
}

/** Typed helper so `main.mjs` can read the manifest without guessing. */
export function readRuntimeManifest(root: string): { version?: string; builtAt?: string; entry: string } | null {
  try {
    const raw = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')) as Record<string, unknown>
    return {
      ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
      ...(typeof raw.builtAt === 'string' ? { builtAt: raw.builtAt } : {}),
      entry: typeof raw.entry === 'string' ? raw.entry : 'packages/harness-adapter/src/core/server.js',
    }
  } catch {
    return null
  }
}

export type { ChildProcess }
