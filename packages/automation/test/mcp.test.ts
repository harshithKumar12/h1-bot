import { describe, expect, test } from 'bun:test'
import { InMemoryPermission } from '@h1bot/contracts'
import { ExecutionEngine, type FetchLike } from '../src/execution.js'
import {
  HttpMcpTransport,
  InMemoryMcpTransport,
  McpClient,
  McpServerRegistry,
  McpToolAdapter,
  McpToolHost,
  hostedToolsFor,
} from '../src/mcp.js'
import type {
  ExecutionContext,
  HostedMcpTool,
  McpRequest,
  McpResponse,
  McpTransport,
  ToolAdapter,
} from '../src/types.js'

const context: ExecutionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'D:/workspace',
  permissionLevel: 'workspace_write',
}

function host(
  adapters: readonly ToolAdapter[] = [{ name: 'echo', execute: async (input) => ({ echoed: input }) }],
  policy: 'allow' | 'deny' | 'ask' = 'allow',
  tools: readonly HostedMcpTool[] = [{ name: 'echo', description: 'Echo', adapter: 'echo' }],
): McpToolHost {
  const engine = new ExecutionEngine({
    permission: new InMemoryPermission({
      policy: () => policy,
      autoDecide: () => 'approved',
    }),
  })
  for (const adapter of adapters) engine.register(adapter)
  return new McpToolHost({ serverName: 'h1bot', serverVersion: '9.9.9', tools, engine, context })
}

function request(method: string, params?: unknown, id: number | string = 1): McpRequest {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }
}

function demoTransport(): InMemoryMcpTransport {
  return new InMemoryMcpTransport(async (request) => {
    switch (request.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'demo', version: '1.2.3' },
          },
        }
      case 'tools/list': {
        const params = request.params as { cursor?: string } | undefined
        if (params?.cursor === 'page2') {
          return { jsonrpc: '2.0', id: request.id ?? null, result: { tools: [{ name: 'two' }] } }
        }
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            tools: [
              { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } },
              { name: '' },
              { type: 'not-a-tool' },
            ],
            nextCursor: 'page2',
          },
        }
      }
      case 'tools/call':
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            content: [
              { type: 'text', text: 'hi' },
              { type: 'image', data: 'ignored' },
              { type: 'text', text: 'there' },
            ],
            isError: false,
          },
        }
      default:
        return { jsonrpc: '2.0', id: request.id ?? null, error: { code: -32601, message: 'nope' } }
    }
  })
}

describe('McpClient', () => {
  test('initialises and reports server info', async () => {
    const transport = demoTransport()
    const client = new McpClient({ serverId: 'demo', transport })
    const info = await client.initialize()
    expect(info).toEqual({
      name: 'demo',
      version: '1.2.3',
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
    })
    expect(client.info()).toEqual(info)
    expect(transport.requests.map((request) => request.method)).toEqual([
      'initialize',
      'notifications/initialized',
    ])
  })

  test('lists tools across pages and filters malformed entries', async () => {
    const transport = demoTransport()
    const client = new McpClient({ serverId: 'demo', transport })
    const tools = await client.listTools()
    expect(tools).toEqual([
      { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } },
      { name: 'two' },
    ])
    expect(transport.requests.some((request) => request.method === 'tools/list')).toBe(true)
  })

  test('calls a tool and keeps only text content', async () => {
    const client = new McpClient({ serverId: 'demo', transport: demoTransport() })
    await expect(client.callTool('echo', { a: 1 })).resolves.toEqual({
      content: [
        { type: 'text', text: 'hi' },
        { type: 'text', text: 'there' },
      ],
      isError: false,
    })
  })

  test('falls back to stable JSON when a result has no text content', async () => {
    const client = new McpClient({
      serverId: 'demo',
      transport: new InMemoryMcpTransport(async (request) => ({
        jsonrpc: '2.0',
        id: request.id ?? null,
        result: { b: 2, a: 1 },
      })),
    })
    const result = await client.callTool('echo', {})
    expect(result.content).toEqual([{ type: 'text', text: '{"a":1,"b":2}' }])
  })

  test('surfaces JSON-RPC errors', async () => {
    const client = new McpClient({ serverId: 'demo', transport: demoTransport() })
    await expect(client.listTools()).resolves.toBeDefined()
    const failing = new McpClient({
      serverId: 'demo',
      transport: new InMemoryMcpTransport(async (request) => ({
        jsonrpc: '2.0',
        id: request.id ?? null,
        error: { code: -32601, message: 'nope' },
      })),
    })
    await expect(failing.initialize()).rejects.toThrow(/error -32601/)
  })

  test('rejects invalid initialize and list responses', async () => {
    const empty = new McpClient({
      serverId: 'demo',
      transport: new InMemoryMcpTransport(async (request) => ({
        jsonrpc: '2.0',
        id: request.id ?? null,
        result: 'nope',
      })),
    })
    await expect(empty.initialize()).rejects.toThrow(/no result/)
    const badList = new McpClient({
      serverId: 'demo',
      transport: new InMemoryMcpTransport(async (request) => ({
        jsonrpc: '2.0',
        id: request.id ?? null,
        result: { tools: 'nope' },
      })),
    })
    await expect(badList.listTools()).rejects.toThrow(/invalid result/)
  })
})

describe('HttpMcpTransport', () => {
  interface Sent {
    url: string
    method: string
    headers: Record<string, string>
    body?: string
  }

  function transportWith(
    responses: readonly { ok?: boolean; status?: number; body: string; session?: string }[],
  ): { transport: HttpMcpTransport; sent: Sent[] } {
    const sent: Sent[] = []
    const fetchFn: FetchLike = async (url, init) => {
      sent.push({
        url,
        method: init.method,
        headers: init.headers as Record<string, string>,
        ...(init.body === undefined ? {} : { body: init.body }),
      })
      const next = responses[sent.length - 1] ?? responses[0]
      return {
        ok: next?.ok ?? true,
        status: next?.status ?? 200,
        headers: { get: (name: string) => (name === 'mcp-session-id' ? (next?.session ?? null) : null) },
        async text() {
          return next?.body ?? ''
        },
      }
    }
    return {
      transport: new HttpMcpTransport({ url: 'https://mcp.example.com/mcp', fetch: fetchFn }),
      sent,
    }
  }

  test('posts JSON-RPC, parses a JSON body and keeps the session id', async () => {
    const { transport, sent } = transportWith([
      { body: '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}', session: 'sess_1' },
      { body: '{"jsonrpc":"2.0","id":2,"result":{"ok":true}}' },
    ])
    const first = await transport.request({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(first.result).toEqual({ ok: true })
    await transport.request({ jsonrpc: '2.0', id: 2, method: 'ping' })
    expect(sent[0]?.url).toBe('https://mcp.example.com/mcp')
    expect(sent[0]?.headers.Accept).toContain('text/event-stream')
    expect(sent[1]?.headers['Mcp-Session-Id']).toBe('sess_1')
  })

  test('parses an SSE-framed response', async () => {
    const { transport } = transportWith([
      { body: 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":1}}\n\n' },
    ])
    await expect(transport.request({ jsonrpc: '2.0', id: 1, method: 'ping' })).resolves.toMatchObject({
      result: { ok: 1 },
    })
  })

  test('rejects non-2xx, malformed and non-http transports', async () => {
    await expect(
      transportWith([{ ok: false, status: 503, body: '' }]).transport.request({
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
      }),
    ).rejects.toThrow(/503/)
    await expect(
      transportWith([{ body: 'not json' }]).transport.request({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    ).rejects.toThrow(/invalid JSON-RPC/)
    expect(() => new HttpMcpTransport({ url: 'ftp://example.com' })).toThrow(/http/)
    expect(() => new HttpMcpTransport({ url: 'https://user:pass@example.com' })).toThrow(/credentials/)
  })

  test('sends notifications without parsing a body', async () => {
    const { transport, sent } = transportWith([{ body: '' }])
    await transport.notify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({ jsonrpc: '2.0', method: 'notifications/initialized' })
  })
})

describe('McpServerRegistry', () => {
  test('adds servers, lists tools, refreshes and builds adapters', async () => {
    const registry = new McpServerRegistry()
    const client = new McpClient({ serverId: 'demo', transport: demoTransport() })
    const tools = await registry.add({ id: 'demo', client })
    expect(tools.map((tool) => tool.name)).toEqual(['echo', 'two'])
    expect(registry.list()).toHaveLength(1)
    expect(registry.list()[0]?.info?.name).toBe('demo')

    const refreshed = await registry.refresh('demo')
    expect(refreshed).toHaveLength(2)

    const adapters = registry.adapters()
    expect(adapters.map((adapter) => adapter.name)).toEqual(['mcp:demo/echo', 'mcp:demo/two'])

    await expect(registry.call('demo', 'echo', {})).resolves.toMatchObject({ isError: false })
    await expect(registry.call('demo', 'nope', {})).rejects.toThrow(/no tool/)
    await expect(registry.call('missing', 'echo', {})).rejects.toThrow(/Unknown MCP server/)
    await expect(registry.add({ id: 'demo', client })).rejects.toThrow(/already registered/)
    await expect(registry.refresh('missing')).rejects.toThrow(/Unknown MCP server/)
  })

  test('closes every transport', async () => {
    let closed = 0
    const base = demoTransport()
    const transport: McpTransport = {
      request: (request) => base.request(request),
      async close() {
        closed += 1
      },
    }
    const registry = new McpServerRegistry()
    await registry.add({ id: 'demo', client: new McpClient({ serverId: 'demo', transport }) })
    await registry.closeAll()
    expect(closed).toBe(1)
    expect(registry.list()).toEqual([])
  })

  test('adapts a remote tool and maps isError to tool_failed', async () => {
    const good = new McpToolAdapter(
      new McpClient({ serverId: 'demo', transport: demoTransport() }),
      { name: 'echo' },
    )
    expect(good.name).toBe('mcp:demo/echo')
    await expect(good.execute({ a: 1 })).resolves.toEqual({ content: ['hi', 'there'] })

    const failing = new McpToolAdapter(
      new McpClient({
        serverId: 'demo',
        transport: new InMemoryMcpTransport(async (request) => ({
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: { content: [{ type: 'text', text: 'bad' }], isError: true },
        })),
      }),
      { name: 'broken' },
    )
    await expect(failing.execute({})).rejects.toThrow(/returned an error/)
  })
})

describe('McpToolHost', () => {
  test('handles initialize, notifications, ping and tools/list', async () => {
    const server = host()
    const init = await server.handle(request('initialize'))
    expect(init.result).toMatchObject({
      protocolVersion: '2024-11-05',
      serverInfo: { name: 'h1bot', version: '9.9.9' },
    })
    await expect(server.handle(request('notifications/initialized'))).resolves.toMatchObject({ result: {} })
    await expect(server.handle(request('ping'))).resolves.toMatchObject({ result: {} })
    const list = await server.handle(request('tools/list'))
    expect(list.result).toEqual({
      tools: [{ name: 'echo', description: 'Echo' }],
    })
  })

  test('routes tools/call through the execution engine and its permission gate', async () => {
    const allowed = await host().handle(request('tools/call', { name: 'echo', arguments: { a: 1 } }))
    expect(allowed.result).toEqual({
      content: [{ type: 'text', text: '{"echoed":{"a":1}}' }],
      isError: false,
    })

    const denied = await host(undefined, 'deny').handle(request('tools/call', { name: 'echo', arguments: {} }))
    expect(denied.result).toMatchObject({ isError: true })
    expect(JSON.stringify(denied.result)).toContain('execution_denied')
  })

  test('returns JSON-RPC errors for bad requests', async () => {
    const server = host()
    await expect(server.handle(request('tools/call', { name: 'nope' }))).resolves.toMatchObject({
      error: { code: -32602 },
    })
    await expect(server.handle(request('tools/call', 'nope'))).resolves.toMatchObject({
      error: { code: -32602 },
    })
    await expect(server.handle(request('unknown/method'))).resolves.toMatchObject({ error: { code: -32601 } })
    await expect(
      server.handle({ jsonrpc: '1.0', id: 1, method: 'ping' } as McpRequest),
    ).resolves.toMatchObject({ error: { code: -32600 } })
  })

  test('validates hosted tool names and duplicates', () => {
    expect(
      () =>
        new McpToolHost({
          serverName: 'h1bot',
          tools: [{ name: 'Bad Name', description: 'x', adapter: 'x' }],
          engine: new ExecutionEngine({ permission: new InMemoryPermission() }),
          context,
        }),
    ).toThrow(/invalid/)
    expect(() =>
      host(undefined, 'allow', [
        { name: 'echo', description: 'a', adapter: 'x' },
        { name: 'echo', description: 'b', adapter: 'y' },
      ]),
    ).toThrow(/duplicated/)
  })
})

describe('hostedToolsFor', () => {
  test('sanitises adapter names and avoids collisions', () => {
    const engine = new ExecutionEngine({ permission: new InMemoryPermission() })
    for (const name of ['a b', 'a_b', 'mcp:demo/echo', '123', '!!']) {
      engine.register({ name, execute: async () => null })
    }
    const tools = hostedToolsFor(engine)
    expect(tools.map((tool) => tool.name)).toEqual(['a_b', 'a_b_2', 'mcp_demo_echo', 'tool', 'tool_2'])
    expect(tools.every((tool) => tool.description.startsWith('H1BOT '))).toBe(true)
  })
})
