import { describe, expect, test } from 'bun:test'
import { InMemoryPermission, InMemorySecrets, type PermissionPolicy } from '@h1bot/contracts'
import { AutomationError } from '../src/errors.js'
import {
  ApiAdapter,
  BrowserAdapter,
  ComputerAdapter,
  ExecutionEngine,
  isPrivateHostname,
  resultString,
  toolCallFingerprint,
  type BrowserDriver,
  type ComputerDriver,
  type FetchLike,
} from '../src/execution.js'
import { IntegrationRegistry } from '../src/integrations.js'
import type { ExecutionContext, IntegrationDefinition, ToolAdapter } from '../src/types.js'

const context: ExecutionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'D:/workspace',
  permissionLevel: 'workspace_write',
}

function engineWith(policy?: PermissionPolicy, decide?: () => 'approved' | 'rejected'): ExecutionEngine {
  return new ExecutionEngine({
    permission: new InMemoryPermission({
      ...(policy === undefined ? {} : { policy }),
      ...(decide === undefined ? {} : { autoDecide: decide }),
    }),
  })
}

function makeAdapter(name: string, run: () => Promise<unknown> = async () => 'ok'): ToolAdapter {
  return { name, execute: run }
}

function integration(overrides: Partial<IntegrationDefinition> = {}): IntegrationDefinition {
  return {
    id: 'example',
    name: 'Example',
    description: 'Example',
    category: 'custom',
    auth: 'api_key',
    secretKey: 'integration.example.token',
    tools: [
      {
        name: 'get_item',
        description: 'Get an item',
        method: 'GET',
        urlTemplate: 'https://api.example.com/items/{id}',
        secretHeader: 'Authorization',
      },
      {
        name: 'create_item',
        description: 'Create an item',
        method: 'POST',
        urlTemplate: 'https://api.example.com/items',
        bodyTemplate: { title: '{title}' },
        secretHeader: 'Authorization',
      },
    ],
    ...overrides,
  }
}

describe('ExecutionEngine', () => {
  test('registers adapters once and exposes names', () => {
    const engine = engineWith()
    engine.register(makeAdapter('echo'))
    expect(engine.has('echo')).toBe(true)
    expect(engine.names()).toEqual(['echo'])
    expect(() => engine.register(makeAdapter('echo'))).toThrow(/already registered/)
    expect(() => engine.register(makeAdapter('  '))).toThrow(/name is required/)
  })

  test('fails closed for unknown tools', async () => {
    const engine = engineWith()
    await expect(engine.execute({ name: 'missing', input: {} }, context)).rejects.toMatchObject({
      code: 'tool_unavailable',
    })
  })

  test('runs an allowed tool', async () => {
    const engine = engineWith()
    engine.register(makeAdapter('echo', async () => 'hello'))
    await expect(engine.execute({ name: 'echo', input: {} }, context)).resolves.toBe('hello')
  })

  test('denies a tool when the permission engine says no', async () => {
    const engine = engineWith(() => 'deny')
    engine.register(makeAdapter('danger'))
    await expect(engine.execute({ name: 'danger', input: {} }, context)).rejects.toMatchObject({
      code: 'execution_denied',
    })
  })

  test('asks a human and runs only after approval', async () => {
    const approved = engineWith(() => 'ask', () => 'approved')
    approved.register(makeAdapter('danger', async () => 'ran'))
    await expect(approved.execute({ name: 'danger', input: {} }, context)).resolves.toBe('ran')

    const rejected = engineWith(() => 'ask', () => 'rejected')
    rejected.register(makeAdapter('danger'))
    await expect(rejected.execute({ name: 'danger', input: {} }, context)).rejects.toMatchObject({
      code: 'approval_rejected',
    })
  })

  test('skipPermission bypasses the gate for pre-gated adapters', async () => {
    const engine = engineWith(() => 'deny')
    engine.register(makeAdapter('inner'))
    await expect(
      engine.execute({ name: 'inner', input: {} }, context, { skipPermission: true }),
    ).resolves.toBe('ok')
  })

  test('wraps adapter failures and preserves AutomationError codes', async () => {
    const engine = engineWith()
    engine.register(
      makeAdapter('broken', async () => {
        throw new Error('socket closed')
      }),
    )
    await expect(engine.execute({ name: 'broken', input: {} }, context)).rejects.toMatchObject({
      code: 'tool_failed',
    })

    engine.register(
      makeAdapter('coded', async () => {
        throw new AutomationError('tool_failed', 'specific')
      }),
    )
    await expect(engine.execute({ name: 'coded', input: {} }, context)).rejects.toMatchObject({
      code: 'tool_failed',
      message: 'specific',
    })
  })

  test('times out a hanging adapter', async () => {
    const engine = engineWith()
    engine.register(makeAdapter('slow', () => new Promise(() => undefined)))
    await expect(
      engine.execute({ name: 'slow', input: {} }, context, { timeoutMs: 5 }),
    ).rejects.toMatchObject({ code: 'tool_timeout' })
  })

  test('tryExecute returns a contract-shaped result', async () => {
    const engine = engineWith()
    engine.register(makeAdapter('echo', async () => ({ value: 1 })))
    await expect(engine.tryExecute({ name: 'echo', input: {} }, context)).resolves.toEqual({
      ok: true,
      output: { value: 1 },
    })
    const failed = await engine.tryExecute({ name: 'missing', input: {} }, context)
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('tool_unavailable')
  })
})

describe('BrowserAdapter', () => {
  const requests: unknown[] = []
  const driver: BrowserDriver = {
    async open(url) {
      requests.push({ open: url })
      return { pageId: 'page_1', url }
    },
    async act(pageId, request) {
      requests.push({ pageId, request })
      return { ok: true }
    },
    async close(pageId) {
      requests.push({ close: pageId })
    },
  }

  test('opens https pages and drives the injected browser', async () => {
    const adapter = new BrowserAdapter({ driver })
    await expect(adapter.execute({ action: 'open', url: 'https://example.com/a' }, context)).resolves.toMatchObject({
      pageId: 'page_1',
    })
    await adapter.execute({ action: 'click', pageId: 'page_1', selector: '#go' }, context)
    await adapter.execute({ action: 'type', pageId: 'page_1', selector: '#q', text: 'hello' }, context)
    await adapter.execute({ action: 'extract', pageId: 'page_1', selector: 'h1', format: 'html' }, context)
    await adapter.execute({ action: 'screenshot', pageId: 'page_1' }, context)
    await adapter.execute({ action: 'close', pageId: 'page_1' }, context)
    expect(requests).toEqual([
      { open: 'https://example.com/a' },
      { pageId: 'page_1', request: { action: 'click', selector: '#go' } },
      { pageId: 'page_1', request: { action: 'type', selector: '#q', text: 'hello' } },
      { pageId: 'page_1', request: { action: 'extract', selector: 'h1', format: 'html' } },
      { pageId: 'page_1', request: { action: 'screenshot' } },
      { close: 'page_1' },
    ])
  })

  test('blocks local hosts by default but allows them on request', async () => {
    await expect(
      new BrowserAdapter({ driver }).execute({ action: 'open', url: 'http://127.0.0.1:3000' }, context),
    ).rejects.toThrow(/local or private/)
    await expect(
      new BrowserAdapter({ driver, allowLocalhost: true }).execute(
        { action: 'open', url: 'http://127.0.0.1:3000' },
        context,
      ),
    ).resolves.toBeDefined()
  })

  test('rejects credentials in URLs and unknown actions', async () => {
    const adapter = new BrowserAdapter({ driver })
    await expect(
      adapter.execute({ action: 'open', url: 'https://user:pass@example.com' }, context),
    ).rejects.toThrow(/credentials/)
    await expect(adapter.execute({ action: 'teleport' }, context)).rejects.toThrow(/not supported/)
    await expect(adapter.execute({ action: 'open', url: 'not a url' }, context)).rejects.toThrow(/absolute URL/)
    await expect(adapter.execute('nope', context)).rejects.toThrow(/must be an object/)
  })
})

describe('ComputerAdapter', () => {
  const driver: ComputerDriver = {
    async screenshot() {
      return { data: 'abc', mimeType: 'image/png' }
    },
    async act(request) {
      return { acted: request.action }
    },
  }

  test('takes screenshots and sends bounded input', async () => {
    const adapter = new ComputerAdapter(driver)
    await expect(adapter.execute({ action: 'screenshot' }, context)).resolves.toEqual({
      data: 'abc',
      mimeType: 'image/png',
    })
    await expect(adapter.execute({ action: 'click', x: 10, y: 20 }, context)).resolves.toEqual({ acted: 'click' })
    await expect(adapter.execute({ action: 'type', text: 'hi' }, context)).resolves.toEqual({ acted: 'type' })
    await expect(adapter.execute({ action: 'key', key: 'Ctrl+A' }, context)).resolves.toEqual({ acted: 'key' })
    await expect(adapter.execute({ action: 'scroll', deltaY: -50 }, context)).resolves.toEqual({ acted: 'scroll' })
    await expect(adapter.execute({ action: 'wait', ms: 5.4 }, context)).resolves.toEqual({ acted: 'wait' })
  })

  test('rejects oversized screenshots and unsafe keys', async () => {
    await expect(
      new ComputerAdapter(driver, { maxScreenshotBytes: 2 }).execute({ action: 'screenshot' }, context),
    ).rejects.toThrow(/too large/)
    await expect(
      new ComputerAdapter(driver).execute({ action: 'key', key: 'x; rm -rf /' }, context),
    ).rejects.toThrow(/unsupported characters/)
    await expect(new ComputerAdapter(driver).execute({ action: 'jump' }, context)).rejects.toThrow(/not supported/)
  })
})

describe('ApiAdapter', () => {
  interface Call {
    url: string
    init: { method: string; headers: Record<string, string>; body?: string }
  }

  async function setup(
    responseBody = '{"ok":true}',
    options: { ok?: boolean; status?: number; allowedHosts?: readonly string[]; secret?: string | null } = {},
  ) {
    const calls: Call[] = []
    const secrets = new InMemorySecrets()
    if (options.secret !== null) await secrets.set('integration.example.token', options.secret ?? 'tok_123456789')
    const fetchFn: FetchLike = async (url, init) => {
      calls.push({ url, init: init as Call['init'] })
      return {
        ok: options.ok ?? true,
        status: options.status ?? 200,
        async text() {
          return responseBody
        },
      }
    }
    const adapter = new ApiAdapter({
      integrations: new IntegrationRegistry([integration()]),
      secrets,
      fetch: fetchFn,
      ...(options.allowedHosts === undefined ? {} : { allowedHosts: options.allowedHosts }),
    })
    return { adapter, calls }
  }

  test('builds an encoded URL, injects the secret and scrubs it from the response', async () => {
    const { adapter, calls } = await setup('{"token":"tok_123456789"}')
    const result = await adapter.execute(
      { integrationId: 'example', tool: 'get_item', values: { id: 'a b/c' } },
      context,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.example.com/items/a%20b%2Fc')
    expect(calls[0]?.init.method).toBe('GET')
    expect(calls[0]?.init.headers.Authorization).toBe('Bearer tok_123456789')
    expect(calls[0]?.init.body).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('tok_123456789')
    expect(result).toEqual({ status: 200, body: { token: '[redacted]' } })
  })

  test('sends JSON bodies with interpolated templates', async () => {
    const { adapter, calls } = await setup('{"created":true}')
    await adapter.execute(
      { integrationId: 'example', tool: 'create_item', values: { title: 'Hello' } },
      context,
    )
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.headers['Content-Type']).toBe('application/json')
    expect(calls[0]?.init.body).toBe('{"title":"Hello"}')
  })

  test('rejects unknown integrations/tools, disallowed hosts and missing values', async () => {
    const { adapter } = await setup()
    await expect(adapter.execute({ integrationId: 'nope', tool: 'x' }, context)).rejects.toThrow(
      /Unknown integration/,
    )
    await expect(adapter.execute({ integrationId: 'example', tool: 'nope' }, context)).rejects.toThrow(
      /Unknown tool/,
    )
    await expect(adapter.execute({ integrationId: 'example', tool: 'get_item' }, context)).rejects.toThrow(
      /required/,
    )
    const restricted = (await setup('{}', { allowedHosts: ['allowed.example'] })).adapter
    await expect(
      restricted.execute({ integrationId: 'example', tool: 'get_item', values: { id: '1' } }, context),
    ).rejects.toMatchObject({ code: 'execution_denied' })
  })

  test('rejects a GET body and static credential headers', async () => {
    const { adapter } = await setup()
    await expect(
      adapter.execute({ integrationId: 'example', tool: 'get_item', values: { id: '1' }, body: {} }, context),
    ).rejects.toThrow(/not allowed on GET/)
    const staticHeader = new ApiAdapter({
      integrations: new IntegrationRegistry([
        integration({
          tools: [
            {
              name: 'bad',
              description: 'bad',
              method: 'GET',
              urlTemplate: 'https://api.example.com/x',
              headers: { authorization: 'Bearer hard-coded' },
            },
          ],
        }),
      ]),
      secrets: new InMemorySecrets(),
    })
    await expect(staticHeader.execute({ integrationId: 'example', tool: 'bad' }, context)).rejects.toThrow(
      /SecretsPort/,
    )
  })

  test('fails closed without a credential or on transport errors', async () => {
    await expect(
      (await setup('{}', { secret: null })).adapter.execute(
        { integrationId: 'example', tool: 'get_item', values: { id: '1' } },
        context,
      ),
    ).rejects.toMatchObject({ code: 'integration_not_configured' })

    const failing = new ApiAdapter({
      integrations: new IntegrationRegistry([integration()]),
      secrets: await (async () => {
        const store = new InMemorySecrets()
        await store.set('integration.example.token', 'tok_123456789')
        return store
      })(),
      fetch: async () => {
        throw new Error('network down')
      },
    })
    await expect(
      failing.execute({ integrationId: 'example', tool: 'get_item', values: { id: '1' } }, context),
    ).rejects.toMatchObject({ code: 'tool_failed' })
  })

  test('reports non-2xx responses without leaking the response body', async () => {
    const { adapter } = await setup('tok_123456789', { ok: false, status: 500 })
    const error = await adapter
      .execute({ integrationId: 'example', tool: 'get_item', values: { id: '1' } }, context)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AutomationError)
    expect((error as AutomationError).code).toBe('tool_failed')
    expect((error as AutomationError).message).toContain('500')
    expect((error as AutomationError).message).not.toContain('tok_123456789')
  })
})

describe('execution helpers', () => {
  test('isPrivateHostname covers loopback, link-local and RFC1918', () => {
    for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.1', '172.31.0.1', '169.254.1.1', '::1', '0.0.0.0']) {
      expect(isPrivateHostname(host)).toBe(true)
    }
    for (const host of ['example.com', '172.32.0.1', '8.8.8.8']) {
      expect(isPrivateHostname(host)).toBe(false)
    }
  })

  test('resultString and toolCallFingerprint', () => {
    expect(resultString({ content: [{ text: 'hi' }] }, 'content[0].text')).toBe('hi')
    expect(resultString({}, 'missing')).toBeUndefined()
    expect(toolCallFingerprint({ name: 'echo', input: { b: 2, a: 1 } })).toBe(
      toolCallFingerprint({ name: 'echo', input: { a: 1, b: 2 } }),
    )
  })
})
