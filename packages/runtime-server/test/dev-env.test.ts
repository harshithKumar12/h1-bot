import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  makeEvent,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type ToolCallRequest,
  type ToolCallResult,
} from '@h1bot/contracts'
import { loadServerConfig, startLocalServer, type LocalServerHandle } from '../src/index.js'
import {
  DevEnvSecrets,
  createDevEnvRedactor,
  loadDevEnv,
  parseEnvFile,
  providerFromDevEnv,
} from '../src/dev-env.js'
import { testEntitlement, waitFor, writeEntitlementCache } from './helpers.js'

const API_KEY = 'smoke-key-0123456789abcdef'
const BASE_URL = 'https://smoke-user:smoke-password@example.invalid/v1'
const MODEL_NAME = 'smoke/model-one'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-devenv-'))
  dirs.push(dir)
  return dir
}

function writeEnv(values: Record<string, string>): { dir: string; path: string } {
  const dir = tempDir()
  const path = join(dir, '.env')
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
  writeFileSync(path, `${text}\n`)
  return { dir, path }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A harness that deliberately leaks dev values into events and errors. */
class LeakyHarness implements HarnessPort {
  private counter = 0
  private readonly runs = new Map<string, { options: HarnessStartOptions; seq: number }>()

  constructor(
    private readonly key: string,
    private readonly url: string,
  ) {}

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.counter += 1
    const runId = `run_leak_${this.counter}`
    this.runs.set(runId, { options, seq: 0 })
    return { runId }
  }

  async stream(
    runId: string,
    handler: (event: EventEnvelope) => void,
    _signal?: AbortSignal,
  ): Promise<void> {
    const run = this.runs.get(runId)
    if (run === undefined) return
    run.seq += 1
    handler(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'agent.message',
          payload: { text: `leaked key ${this.key} and url ${this.url}` },
        },
        run.seq,
      ),
    )
    throw new Error(`provider rejected ${this.key} at ${this.url}`)
  }

  async callTool(_request: ToolCallRequest): Promise<ToolCallResult> {
    return { ok: true }
  }

  async stop(_runId: string): Promise<void> {
    return undefined
  }

  isRunning(_runId: string): boolean {
    return false
  }
}

describe('dev .env source', () => {
  test('parses assignments, quotes, comments and export prefixes', () => {
    const parsed = parseEnvFile(
      ['# comment', 'API_KEY="quoted-value"', "BASE_URL='http://example.invalid'", 'export MODEL_NAME=m/n', 'IGNORED'].join(
        '\n',
      ),
    )
    expect(parsed.API_KEY).toBe('quoted-value')
    expect(parsed.BASE_URL).toBe('http://example.invalid')
    expect(parsed.MODEL_NAME).toBe('m/n')
    expect(parsed.IGNORED).toBeUndefined()
  })

  test('maps MODEL_NAME, BASE_URL and API_KEY to the OpenAI-compatible provider', () => {
    const { path } = writeEnv({ API_KEY, BASE_URL, MODEL_NAME })
    const settings = loadDevEnv({ env: { H1BOT_DEV_ENV: '1' }, path })
    const mapped = providerFromDevEnv(settings)
    expect(mapped.provider.id).toBe('smoke')
    expect(mapped.provider.defaultBaseUrl).toBe(BASE_URL)
    expect(mapped.provider.defaultModel).toBe('model-one')
    expect(mapped.modelRef).toEqual({ provider: 'smoke', model: 'model-one', baseUrl: BASE_URL })
    expect(new DevEnvSecrets(settings).modelSecretKey).toBe('model.smoke.apiKey')
  })

  test('refuses production and packaged builds without echoing values', () => {
    const { path } = writeEnv({ API_KEY, BASE_URL, MODEL_NAME })
    for (const env of [
      { H1BOT_DEV_ENV: '1', NODE_ENV: 'production' },
      { H1BOT_DEV_ENV: '1', H1BOT_PACKAGED: '1' },
    ]) {
      let message = ''
      try {
        loadDevEnv({ env, path })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).not.toBe('')
      expect(message.toLowerCase()).toMatch(/env|production|packaged/)
      expect(message).not.toContain(API_KEY)
      expect(message).not.toContain(BASE_URL)
    }
  })

  test('refuses when disabled, missing or without API_KEY', () => {
    const { path } = writeEnv({ BASE_URL, MODEL_NAME })
    expect(() => loadDevEnv({ env: {}, path })).toThrow()
    expect(() => loadDevEnv({ env: { H1BOT_DEV_ENV: '1' }, path })).toThrow()
    expect(() =>
      loadDevEnv({ env: { H1BOT_DEV_ENV: '1' }, path: join(path, 'missing', '.env') }),
    ).toThrow()
  })

  test('is read-only and only advertises names', async () => {
    const { path } = writeEnv({ API_KEY, BASE_URL, MODEL_NAME })
    const secrets = new DevEnvSecrets(loadDevEnv({ env: { H1BOT_DEV_ENV: '1' }, path }))
    expect(await secrets.get('model.smoke.apiKey')).toBe(API_KEY)
    expect(await secrets.get('model.other.apiKey')).toBe(API_KEY)
    expect(await secrets.get('model.smoke.other')).toBeNull()
    expect(await secrets.list()).toEqual(['model.smoke.apiKey', 'dev.model.baseUrl'])
    await expect(secrets.set('model.smoke.apiKey', 'x')).rejects.toThrow()
    await expect(secrets.delete('model.smoke.apiKey')).rejects.toThrow()
  })

  test('the redactor scrubs the key, the URL and its credentials', () => {
    const { path } = writeEnv({ API_KEY, BASE_URL, MODEL_NAME })
    const redactor = createDevEnvRedactor(loadDevEnv({ env: { H1BOT_DEV_ENV: '1' }, path }))
    const text = `key=${API_KEY} url=${BASE_URL} password=smoke-password`
    const redacted = redactor.redactText(text)
    expect(redacted).not.toContain(API_KEY)
    expect(redacted).not.toContain(BASE_URL)
    expect(redacted).not.toContain('smoke-password')
  })

  test('a running server keeps dev values out of logs, events, diagnostics and errors', async () => {
    const { dir, path } = writeEnv({ API_KEY, BASE_URL, MODEL_NAME })
    const config = loadServerConfig({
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
    })
    writeEntitlementCache(config.entitlementCachePath, testEntitlement())

    const logs: string[] = []
    const handle: LocalServerHandle = await startLocalServer({
      config,
      env: { H1BOT_DEV_ENV: '1', H1BOT_DEV_ENV_FILE: path, NODE_ENV: 'test' },
      harness: new LeakyHarness(API_KEY, BASE_URL),
      autoResume: false,
      writeDescriptor: false,
      logger: (line) => logs.push(line),
    })

    const request = (method: string, route: string, body?: unknown): Promise<Response> => {
      const payload = body === undefined && method !== 'GET' ? {} : body
      return fetch(`${handle.url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${handle.token}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      })
    }
    const json = async <T>(method: string, route: string, body?: unknown): Promise<T> => {
      const response = await request(method, route, body)
      const text = await response.text()
      if (!response.ok) throw new Error(`${method} ${route} -> ${response.status}: ${text}`)
      return JSON.parse(text) as T
    }

    try {
      const bot = await json<{ id: string }>('POST', '/api/bots', {
        name: 'Leak test',
        permissionLevel: 'restricted_shell',
        model: { provider: 'smoke', model: 'model-one' },
      })
      const task = await json<{ id: string }>('POST', '/api/tasks', {
        botId: bot.id,
        goal: 'leak test',
        todos: [{ title: 'leak' }],
      })
      await json('POST', `/api/tasks/${task.id}/start`)

      const detail = await waitFor(
        () => json<{ state: string }>('GET', `/api/tasks/${task.id}`),
        (value) => value.state === 'failed' || value.state === 'cancelled' || value.state === 'done',
        15_000,
      )
      const events = await json<unknown[]>('GET', `/api/tasks/${task.id}/events`)
      const diagnostics = await json<unknown>('GET', '/api/diagnostics/export')
      const secretNames = await json<string[]>('GET', '/api/secrets')

      const surfaces: Record<string, string> = {
        logs: logs.join('\n'),
        events: JSON.stringify(events),
        task: JSON.stringify(detail),
        diagnostics: JSON.stringify(diagnostics),
        secrets: JSON.stringify(secretNames),
      }
      for (const [surface, text] of Object.entries(surfaces)) {
        expect(text, `${surface} contains the API key`).not.toContain(API_KEY)
        expect(text, `${surface} contains the base URL`).not.toContain(BASE_URL)
        expect(text, `${surface} contains the URL password`).not.toContain('smoke-password')
      }
      expect(secretNames).toContain('model.smoke.apiKey')
      expect(JSON.stringify(diagnostics)).not.toContain('smoke-user')
    } finally {
      await handle.close()
    }
  })
})
