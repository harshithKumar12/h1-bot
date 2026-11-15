import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  RuntimeServer,
  RuntimeServerError,
  readRuntimeManifest,
  readServerDescriptor,
  type RuntimeChild,
  type RuntimeServerOptions,
} from '../src/shell/runtime-server'

/**
 * The supervisor is the seam between Electron (Node) and the sidecar (Bun).
 * These tests drive it with scripted fake children, so nothing starts a process.
 */

const TOKEN = 'launch-token-0123456789abcdef'
const DIRECTORY = 'packages/harness-adapter/src/core/server.js'

interface FakeChild extends RuntimeChild {
  readonly written: string[]
  readonly killed: NodeJS.Signals[]
  readonly ended: boolean
  emitData(text: string): void
  emitError(error: Error): void
  exit(code: number | null, signal?: string | null): void
}

function fakeChild(pid = 4242): FakeChild {
  const exitListeners: ((code: number | null, signal: string | null) => void)[] = []
  const errorListeners: ((error: Error) => void)[] = []
  const dataListeners: ((chunk: Buffer | string) => void)[] = []
  // Chunks emitted before a listener attaches are replayed, so a test can script
  // a whole child up front and let the supervisor catch up.
  const buffered: string[] = []
  let ended = false
  const stdout = {
    on(_event: 'data', listener: (chunk: Buffer | string) => void) {
      dataListeners.push(listener)
      for (const chunk of buffered.splice(0)) listener(chunk)
      return stdout
    },
  }
  const written: string[] = []
  const killed: NodeJS.Signals[] = []
  const child: FakeChild = {
    pid,
    written,
    killed,
    get ended() {
      return ended
    },
    stdin: {
      write(chunk: string) {
        written.push(chunk)
        return true
      },
      end() {
        ended = true
        return undefined
      },
    },
    stdout,
    stderr: { on: () => undefined },
    on(event: 'exit' | 'error', listener: (...args: never[]) => void) {
      if (event === 'exit') exitListeners.push(listener as (code: number | null, signal: string | null) => void)
      else errorListeners.push(listener as (error: Error) => void)
      return child
    },
    kill(signal = 'SIGKILL') {
      killed.push(signal)
      return true
    },
    emitData(text) {
      if (dataListeners.length === 0) buffered.push(text)
      else for (const listener of dataListeners) listener(text)
    },
    emitError(error) {
      for (const listener of errorListeners) listener(error)
    },
    exit(code, signal = null) {
      for (const listener of exitListeners) listener(code, signal)
    },
  }
  return child
}

function runtimeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'h1bot-runtime-root-'))
  mkdirSync(path.join(root, 'packages', 'harness-adapter', 'src', 'core'), { recursive: true })
  writeFileSync(path.join(root, 'h1bot-runtime.exe'), 'stub')
  writeFileSync(path.join(root, DIRECTORY), 'stub')
  writeFileSync(
    path.join(root, 'manifest.json'),
    JSON.stringify({ runtime: 'h1bot-runtime.exe', entry: DIRECTORY, version: '1.2.3' }),
  )
  return root
}

function tempDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'h1bot-runtime-data-'))
}

function writeDescriptor(dir: string, pid: number, overrides: Record<string, unknown> = {}): string {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'local-server.json')
  writeFileSync(
    file,
    JSON.stringify({
      url: 'http://127.0.0.1:53311',
      host: '127.0.0.1',
      port: 53311,
      token: TOKEN,
      pid,
      version: '1.2.3',
      startedAt: 1,
      ...overrides,
    }),
  )
  return file
}

interface Harness {
  readonly server: RuntimeServer
  /** The child the first launch hands out. */
  readonly child: FakeChild
  readonly logs: string[]
  readonly dataDir: string
  readonly root: string
}

/**
 * `children` are handed out in order, one per launch, so a restart test can
 * script both processes up front.
 */
function makeServer(overrides: Partial<RuntimeServerOptions> = {}, children: FakeChild[] = [fakeChild()]): Harness {
  const root = overrides.runtimeRoot ?? runtimeRoot()
  const dir = overrides.dataDir ?? tempDataDir()
  const logs: string[] = []
  const queue = [...children]
  const { deps: depOverrides, ...rest } = overrides
  const server = new RuntimeServer({
    runtimeRoot: root,
    dataDir: dir,
    version: '1.2.3',
    packaged: true,
    controlPlaneUrl: 'https://api.example.test',
    websiteUrl: 'https://example.test',
    logger: (line) => logs.push(line),
    ...rest,
    deps: {
      // Each launch takes the next scripted child, so a restart test can script
      // both processes up front.
      spawn: () => queue.shift() ?? fakeChild(),
      fetchImpl: async () => new Response('{}', { status: 200 }),
      sleep: async () => undefined,
      // The fake descriptor pid counts as alive unless a test says otherwise.
      isAlive: () => true,
      now: () => 1,
      ...depOverrides,
    },
  })
  return { server, child: children[0] ?? fakeChild(), logs, dataDir: dir, root }
}

describe('runtime server supervisor', () => {
  it('resolves with the descriptor target once the server reports ready', async () => {
    const { server, child, dataDir: dir } = makeServer()
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    child.emitData('noise\n{"type":"ready","url":"http://127.0.0.1:53311"}\n')
    await expect(started).resolves.toEqual({ url: 'http://127.0.0.1:53311', token: TOKEN })
    expect(server.server).toEqual({ url: 'http://127.0.0.1:53311', token: TOKEN })
    expect(server.pid).toBe(child.pid)
  })

  it('never writes the launch token to the log', async () => {
    const { server, child, dataDir: dir, logs } = makeServer()
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    // A line that echoes the token must be redacted on the way into the log.
    child.emitData(`{"type":"ready","token":"${TOKEN}"}\n`)
    await started
    expect(server.log).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(TOKEN)
  })

  it('removes a descriptor left by a dead process before it starts', async () => {
    const child = fakeChild()
    const { server, dataDir: dir } = makeServer(
      {
        deps: {
          spawn: () => child,
          fetchImpl: async () => new Response('{}', { status: 200 }),
          sleep: async () => undefined,
          isAlive: () => false,
          now: () => 1,
        },
      },
      [child],
    )
    const file = writeDescriptor(dir, 999_999)
    const started = server.start()
    expect(existsSync(file)).toBe(false)
    writeDescriptor(dir, child.pid ?? 0)
    child.emitData('{"type":"ready"}\n')
    await started
    expect(server.log).toContain('stale descriptor')
  })

  it('fails with an actionable error when the runtime files are missing', async () => {
    const { server } = makeServer({ runtimeRoot: mkdtempSync(path.join(tmpdir(), 'h1bot-runtime-empty-')) })
    const error = await server.start().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RuntimeServerError)
    expect((error as RuntimeServerError).message).toContain('Reinstall H1BOT')
  })

  it('surfaces the server log when startup fails', async () => {
    const failed = fakeChild()
    const { server, dataDir: dir } = makeServer(
      {
        backoffMs: [0],
        // Refuse to adopt: nothing else is listening, so the failure stands.
        deps: {
          spawn: () => failed,
          fetchImpl: async () => {
            throw new Error('connect ECONNREFUSED')
          },
          sleep: async () => undefined,
          isAlive: () => true,
          now: () => 1,
        },
      },
      [failed],
    )
    writeDescriptor(dir, failed.pid ?? 0)
    const started = server.start()
    failed.emitData('{"type":"failed","message":"Windows Credential Manager did not answer."}\n')
    failed.exit(1)
    const error = await started.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RuntimeServerError)
    expect((error as RuntimeServerError).message).toContain('Windows Credential Manager')
  })

  it('adopts a server another process left running', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
    const child = fakeChild()
    const dir = tempDataDir()
    writeDescriptor(dir, 4321)
    const { server } = makeServer(
      {
        dataDir: dir,
        backoffMs: [0],
        deps: {
          spawn: () => child,
          fetchImpl,
          sleep: async () => undefined,
          isAlive: (pid) => pid === 4321,
          now: () => 1,
        },
      },
      [child],
    )
    const started = server.start()
    child.exit(1)
    await expect(started).resolves.toEqual({ url: 'http://127.0.0.1:53311', token: TOKEN })
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:53311/api/health',
      expect.objectContaining({ headers: { authorization: `Bearer ${TOKEN}` } }),
    )
    expect(server.log).toContain('adopted')
  })

  it('restarts after a crash with the first backoff step and reports it', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onRestart = vi.fn()
    const dir = tempDataDir()
    writeDescriptor(dir, 2222)
    const { server } = makeServer({ dataDir: dir, backoffMs: [0, 0], onRestart }, [first, second])
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started
    first.exit(1)
    // The replacement publishes its own descriptor (its own pid) before ready,
    // as the real server does; the supervisor must not settle on the first
    // child's leftover descriptor.
    writeDescriptor(dir, 2222)
    second.emitData('{"type":"ready"}\n')
    await vi.waitFor(() => expect(onRestart).toHaveBeenCalledTimes(1))
    expect(server.log).toContain('restarting the local server in 0 ms')
    expect(server.server).toEqual({ url: 'http://127.0.0.1:53311', token: TOKEN })
  })

  it('announces the stop, then recovers on a new port after a crash', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onStopped = vi.fn()
    const onRestart = vi.fn()
    const dir = tempDataDir()
    // The replacement publishes a different port, as a real restart does.
    second.emitData('{"type":"ready","url":"http://127.0.0.1:53422"}\n')
    const { server } = makeServer({ dataDir: dir, backoffMs: [0, 0], onStopped, onRestart }, [first, second])
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started
    expect(server.server?.url).toBe('http://127.0.0.1:53311')

    writeDescriptor(dir, 2222, { url: 'http://127.0.0.1:53422', port: 53422 })
    first.exit(1)

    // The window must learn about the gap before the replacement is ready…
    await vi.waitFor(() => expect(onStopped).toHaveBeenCalledWith({ willRestart: true }))
    // …and then receive the new target, not the dead one.
    await vi.waitFor(() =>
      expect(onRestart).toHaveBeenCalledWith({ url: 'http://127.0.0.1:53422', token: TOKEN }),
    )
    expect(server.server).toEqual({ url: 'http://127.0.0.1:53422', token: TOKEN })
  })

  it('gives up when the crash uses the only backoff step', async () => {
    const first = fakeChild(1111)
    const onFatal = vi.fn()
    const onStopped = vi.fn()
    const dir = tempDataDir()
    const { server } = makeServer(
      {
        dataDir: dir,
        backoffMs: [0],
        onFatal,
        onStopped,
        deps: {
          fetchImpl: async () => {
            throw new Error('connect ECONNREFUSED')
          },
          sleep: async () => undefined,
          isAlive: () => true,
          now: () => 1,
        },
      },
      [first],
    )
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    // The crash takes the only retry step, so recovery gives up without a
    // replacement spawn. The last broadcast is final: Retry, not "restarting".
    first.exit(1)
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalledTimes(1))
    expect(server.server).toBeNull()
    expect(onStopped).toHaveBeenLastCalledWith({ willRestart: false })
  })

  it('gives up when a replacement dies before it reports ready', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onFatal = vi.fn()
    const onStopped = vi.fn()
    const dir = tempDataDir()
    const { server } = makeServer(
      {
        dataDir: dir,
        backoffMs: [0, 0],
        onFatal,
        onStopped,
        deps: {
          fetchImpl: async () => {
            throw new Error('connect ECONNREFUSED')
          },
          sleep: async () => undefined,
          isAlive: () => true,
          now: () => 1,
        },
      },
      [first, second],
    )
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    // The crash uses the first step; the replacement then dies before it
    // reports ready and nothing is listening to adopt.
    first.exit(1)
    await vi.waitFor(() => expect(server.pid).toBe(2222))
    second.exit(1)

    await vi.waitFor(() => expect(onFatal).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    expect(server.server).toBeNull()
    expect(onStopped).toHaveBeenLastCalledWith({ willRestart: false })
  })

  it('stops and starts a fresh server on Retry, with a new port', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onStopped = vi.fn()
    const dir = tempDataDir()
    writeDescriptor(dir, 1111)
    const { server } = makeServer({ dataDir: dir, onStopped }, [first, second])
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    const restarted = server.restart()
    // A deliberate stop is not a crash: no blocking "stopped" broadcast.
    first.exit(0)
    writeDescriptor(dir, 2222, { url: 'http://127.0.0.1:53422', port: 53422 })
    second.emitData('{"type":"ready","url":"http://127.0.0.1:53422"}\n')

    await expect(restarted).resolves.toEqual({ url: 'http://127.0.0.1:53422', token: TOKEN })
    expect(server.server).toEqual({ url: 'http://127.0.0.1:53422', token: TOKEN })
    expect(onStopped).not.toHaveBeenCalled()
    expect(first.written).toContain('shutdown\n')
  })

  it('shares one attempt when Retry is pressed twice', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const dir = tempDataDir()
    writeDescriptor(dir, 1111)
    const { server } = makeServer({ dataDir: dir }, [first, second])
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    const one = server.restart()
    const two = server.restart()
    expect(two).toBe(one)
    first.exit(0)
    writeDescriptor(dir, 2222, { url: 'http://127.0.0.1:53422', port: 53422 })
    second.emitData('{"type":"ready","url":"http://127.0.0.1:53422"}\n')
    await one
    expect(server.server?.url).toBe('http://127.0.0.1:53422')
  })

  it('joins the crash restart already in flight instead of killing it', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onRestart = vi.fn()
    const dir = tempDataDir()
    const { server } = makeServer({ dataDir: dir, backoffMs: [0, 0], onRestart }, [first, second])
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    // The crash supervisor has spawned the replacement but it is still booting
    // (no ready line yet): killing it now would leave its lease behind and the
    // next start would lose the lock race for the whole backoff.
    first.exit(1)
    await vi.waitFor(() => expect(server.pid).toBe(2222))

    const retried = server.restart()
    writeDescriptor(dir, 2222, { url: 'http://127.0.0.1:53422', port: 53422 })
    second.emitData('{"type":"ready","url":"http://127.0.0.1:53422"}\n')

    await expect(retried).resolves.toEqual({ url: 'http://127.0.0.1:53422', token: TOKEN })
    // The in-flight child was neither killed nor asked to shut down.
    expect(second.killed).toEqual([])
    expect(second.written).toEqual([])
    await vi.waitFor(() => expect(onRestart).toHaveBeenCalledTimes(1))
  })

  it('ignores a ready line while the descriptor belongs to an earlier child', async () => {
    const first = fakeChild(1111)
    const second = fakeChild(2222)
    const onRestart = vi.fn()
    const dir = tempDataDir()
    const { server } = makeServer({ dataDir: dir, backoffMs: [0, 0], onRestart }, [first, second])
    writeDescriptor(dir, 1111)
    const started = server.start()
    first.emitData('{"type":"ready"}\n')
    await started

    first.exit(1)
    await vi.waitFor(() => expect(server.pid).toBe(2222))
    // A descriptor left by the previous child must not satisfy this one's
    // handshake even though the replacement printed a "ready" line.
    writeDescriptor(dir, 1111, { url: 'http://127.0.0.1:53999', port: 53999 })
    second.emitData('{"type":"ready"}\n')
    await vi.waitFor(() => expect(server.log).toContain('ignoring a descriptor'))
    expect(server.server).toBeNull()

    writeDescriptor(dir, 2222, { url: 'http://127.0.0.1:53422', port: 53422 })
    second.emitData('{"type":"ready","url":"http://127.0.0.1:53422"}\n')
    await vi.waitFor(() => expect(onRestart).toHaveBeenCalledTimes(1))
    expect(server.server).toEqual({ url: 'http://127.0.0.1:53422', token: TOKEN })
  })

  it('asks the sidecar to shut down on stdin before killing it', async () => {
    const { server, child, dataDir: dir } = makeServer()
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    child.emitData('{"type":"ready"}\n')
    await started
    const stopping = server.stop()
    child.exit(0)
    await stopping
    expect(child.written).toContain('shutdown\n')
    expect(child.ended).toBe(true)
    expect(child.killed).toEqual([])
    expect(server.server).toBeNull()
  })

  it('kills a sidecar that ignores the shutdown request', async () => {
    const { server, child, dataDir: dir } = makeServer()
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    child.emitData('{"type":"ready"}\n')
    await started
    vi.useFakeTimers()
    const stopping = server.stop()
    // No exit event: the grace period must end in a kill.
    await vi.advanceTimersByTimeAsync(3_100)
    vi.useRealTimers()
    await stopping
    expect(child.killed).toEqual(['SIGKILL'])
  })

  it('passes only allow-listed variables plus its own paths to the child', async () => {
    const seen: Record<string, unknown>[] = []
    const child = fakeChild()
    const { server, dataDir: dir } = makeServer(
      {
        deps: {
          spawn: (_command, _args, options) => {
            seen.push(options)
            return child
          },
          fetchImpl: async () => new Response('{}', { status: 200 }),
          sleep: async () => undefined,
          isAlive: () => true,
          now: () => 1,
          env: { PATH: 'C:\\bin', API_KEY: 'sk-should-never-be-here', H1BOT_DEV_ENV: '1' },
        },
      },
      [child],
    )
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    child.emitData('{"type":"ready"}\n')
    await started
    const env = (seen[0] as { env: Record<string, string> }).env
    expect(env.PATH).toBe('C:\\bin')
    expect(env.API_KEY).toBeUndefined()
    expect(env.H1BOT_DEV_ENV).toBeUndefined()
    expect(env.H1BOT_PACKAGED).toBe('1')
    expect(env.H1BOT_DATA_DIR).toBe(dir)
    expect(env.H1BOT_DESCRIPTOR_PATH).toBe(path.join(dir, 'local-server.json'))
    expect(env.H1BOT_CONTROL_PLANE_URL).toBe('https://api.example.test')
    expect(env.H1BOT_WEBSITE_URL).toBe('https://example.test')
    expect(env.H1BOT_VERSION).toBe('1.2.3')
  })

  it('launches the runtime with the manifest entry relative to the root', async () => {
    const seen: { command: string; args: readonly string[] }[] = []
    const child = fakeChild()
    const { server, root, dataDir: dir } = makeServer(
      {
        deps: {
          spawn: (command, args) => {
            seen.push({ command, args })
            return child
          },
          fetchImpl: async () => new Response('{}', { status: 200 }),
          sleep: async () => undefined,
          isAlive: () => true,
          now: () => 1,
        },
      },
      [child],
    )
    writeDescriptor(dir, child.pid ?? 0)
    const started = server.start()
    child.emitData('{"type":"ready"}\n')
    await started
    expect(seen[0]?.command).toBe(path.join(root, 'h1bot-runtime.exe'))
    expect(seen[0]?.args).toEqual([path.join(root, DIRECTORY)])
  })
})

describe('descriptor handling', () => {
  it('accepts a loopback descriptor and rejects everything else', () => {
    const good = writeDescriptor(tempDataDir(), 7)
    expect(readServerDescriptor(good)).toMatchObject({ token: TOKEN, port: 53311 })

    const cases: Record<string, unknown>[] = [
      { url: 'https://127.0.0.1:53311' },
      { url: 'http://10.0.0.5:53311' },
      { token: 'short' },
      { port: null },
    ]
    for (const overrides of cases) {
      expect(readServerDescriptor(writeDescriptor(tempDataDir(), 7, overrides))).toBeNull()
    }
  })

  it('returns null for a missing or unreadable file', () => {
    const dir = tempDataDir()
    expect(readServerDescriptor(path.join(dir, 'missing.json'))).toBeNull()
    writeFileSync(path.join(dir, 'bad.json'), '{not json')
    expect(readServerDescriptor(path.join(dir, 'bad.json'))).toBeNull()
  })

  it('reads the runtime manifest and reports nothing when it is absent', () => {
    expect(readRuntimeManifest(runtimeRoot())?.entry).toBe(DIRECTORY)
    expect(readRuntimeManifest(tempDataDir())).toBeNull()
    expect(() => readFileSync(path.join(runtimeRoot(), 'manifest.json'), 'utf8')).not.toThrow()
  })
})

