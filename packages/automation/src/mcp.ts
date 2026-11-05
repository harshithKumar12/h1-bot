import { AutomationError } from './errors.js'
import type {
  ExecutionContext,
  HostedMcpTool,
  McpRequest,
  McpResponse,
  McpToolInfo,
  McpToolResult,
  McpTransport,
  ToolAdapter,
} from './types.js'
import type { ExecutionEngine, FetchLike, FetchResponseLike } from './execution.js'
import { isRecord, stableStringify, truncate } from './util.js'

const MCP_PROTOCOL_VERSION = '2024-11-05'
const MAX_TOOL_TEXT = 512 * 1024
const MAX_PAGES = 20

function rpcError(id: string | number | null, code: number, message: string): McpResponse {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function requireParams(params: unknown): Record<string, unknown> {
  if (!isRecord(params)) throw new AutomationError('invalid_definition', 'MCP params must be an object')
  return params
}

// ---------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------

/** Handler-backed transport used by tests and by in-process MCP servers. */
export class InMemoryMcpTransport implements McpTransport {
  private readonly handler: (request: McpRequest) => Promise<McpResponse>
  readonly requests: McpRequest[] = []

  constructor(handler: (request: McpRequest) => Promise<McpResponse>) {
    this.handler = handler
  }

  async request(request: McpRequest): Promise<McpResponse> {
    this.requests.push(request)
    return this.handler(request)
  }

  async notify(notification: McpRequest): Promise<void> {
    this.requests.push(notification)
    await this.handler(notification)
  }
}

export interface HttpMcpTransportOptions {
  readonly url: string
  readonly fetch?: FetchLike
  readonly headers?: Readonly<Record<string, string>>
}

/**
 * Streamable-HTTP MCP transport: JSON-RPC over POST, with a session id header
 * and support for an SSE-framed response body. It does not print, log or
 * persist any header it receives.
 */
export class HttpMcpTransport implements McpTransport {
  private readonly url: string
  private readonly fetchFn: FetchLike
  private readonly headers: Readonly<Record<string, string>>
  private sessionId: string | undefined

  constructor(options: HttpMcpTransportOptions) {
    let parsed: URL
    try {
      parsed = new URL(options.url)
    } catch {
      throw new AutomationError('invalid_definition', 'MCP transport URL must be absolute')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AutomationError('invalid_definition', 'MCP transport URL must be http(s)')
    }
    if (parsed.username !== '' || parsed.password !== '') {
      throw new AutomationError('invalid_definition', 'MCP transport URL must not embed credentials')
    }
    this.url = parsed.toString()
    this.fetchFn =
      options.fetch ??
      (async (url, init) => {
        const response = await globalThis.fetch(url, init as RequestInit)
        return response as unknown as FetchResponseLike
      })
    this.headers = options.headers ?? {}
  }

  async request(request: McpRequest): Promise<McpResponse> {
    const response = await this.fetchFn(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...this.headers,
        ...(this.sessionId === undefined ? {} : { 'Mcp-Session-Id': this.sessionId }),
      },
      body: JSON.stringify(request),
    })
    const session = response.headers?.get('mcp-session-id')
    if (session) this.sessionId = session
    if (!response.ok) {
      throw new AutomationError('tool_failed', `MCP server returned ${response.status}`)
    }
    const text = await response.text()
    const parsed = parseMcpBody(text)
    if (parsed === null) throw new AutomationError('tool_failed', 'MCP server returned an invalid JSON-RPC response')
    return parsed
  }

  async notify(notification: McpRequest): Promise<void> {
    await this.fetchFn(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.headers,
        ...(this.sessionId === undefined ? {} : { 'Mcp-Session-Id': this.sessionId }),
      },
      body: JSON.stringify(notification),
    })
  }
}

function parseMcpBody(text: string): McpResponse | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  try {
    return JSON.parse(trimmed) as McpResponse
  } catch {
    // SSE frame: take the last `data:` line that parses.
    const lines = trimmed.split(/\r?\n/).filter((line) => line.startsWith('data:'))
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (line === undefined) continue
      try {
        return JSON.parse(line.slice(5).trim()) as McpResponse
      } catch {
        // keep looking
      }
    }
    return null
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface McpClientOptions {
  readonly serverId: string
  readonly transport: McpTransport
}

export interface McpServerInfo {
  readonly name: string
  readonly version?: string
  readonly protocolVersion?: string
  readonly capabilities?: unknown
}

export class McpClient {
  readonly serverId: string
  private readonly transport: McpTransport
  private nextId = 1
  private serverInfo: McpServerInfo | undefined

  constructor(options: McpClientOptions) {
    this.serverId = options.serverId
    this.transport = options.transport
  }

  async initialize(): Promise<McpServerInfo> {
    const response = await this.transport.request({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        clientInfo: { name: 'h1bot-automation', version: '0.0.0' },
      },
    })
    this.assertOk(response)
    const result = response.result
    if (!isRecord(result)) throw new AutomationError('tool_failed', 'MCP initialize returned no result')
    this.serverInfo = {
      name: typeof result.serverInfo === 'object' && result.serverInfo !== null && 'name' in result.serverInfo
        ? String((result.serverInfo as Record<string, unknown>).name)
        : this.serverId,
      ...(isRecord(result.serverInfo) && typeof result.serverInfo.version === 'string'
        ? { version: result.serverInfo.version }
        : {}),
      ...(typeof result.protocolVersion === 'string' ? { protocolVersion: result.protocolVersion } : {}),
      capabilities: result.capabilities,
    }
    await this.transport.notify?.({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return this.serverInfo
  }

  info(): McpServerInfo | undefined {
    return this.serverInfo
  }

  async listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const response = await this.transport.request({
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'tools/list',
        params: cursor === undefined ? {} : { cursor },
      })
      this.assertOk(response)
      const result = response.result
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        throw new AutomationError('tool_failed', 'MCP tools/list returned an invalid result')
      }
      for (const tool of result.tools) {
        if (!isRecord(tool) || typeof tool.name !== 'string' || tool.name.trim() === '') continue
        tools.push({
          name: tool.name,
          ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
          ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
        })
      }
      cursor = typeof result.nextCursor === 'string' ? result.nextCursor : undefined
      if (cursor === undefined) break
    }
    return tools
  }

  async callTool(name: string, args: unknown): Promise<McpToolResult> {
    const response = await this.transport.request({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'tools/call',
      params: { name, arguments: isRecord(args) ? args : {} },
    })
    this.assertOk(response)
    const result = response.result
    if (!isRecord(result)) throw new AutomationError('tool_failed', 'MCP tools/call returned no result')
    const content: { type: 'text'; text: string }[] = []
    let total = 0
    if (Array.isArray(result.content)) {
      for (const item of result.content) {
        if (!isRecord(item) || item.type !== 'text' || typeof item.text !== 'string') continue
        const text = truncate(item.text, MAX_TOOL_TEXT - total)
        total += text.length
        content.push({ type: 'text', text })
        if (total >= MAX_TOOL_TEXT) break
      }
    }
    if (content.length === 0) {
      content.push({ type: 'text', text: truncate(stableStringify(result), MAX_TOOL_TEXT) })
    }
    return { content, isError: result.isError === true }
  }

  async close(): Promise<void> {
    await this.transport.close?.()
  }

  private assertOk(response: McpResponse): void {
    if (response.error !== undefined) {
      throw new AutomationError('tool_failed', `MCP ${this.serverId} error ${response.error.code}: ${response.error.message}`)
    }
  }
}

/** Exposes one remote MCP tool as an execution-engine adapter. */
export class McpToolAdapter implements ToolAdapter {
  readonly name: string
  private readonly client: McpClient
  private readonly toolName: string

  constructor(client: McpClient, tool: McpToolInfo) {
    this.client = client
    this.toolName = tool.name
    this.name = `mcp:${client.serverId}/${tool.name}`
  }

  async execute(input: unknown): Promise<unknown> {
    const result = await this.client.callTool(this.toolName, input)
    if (result.isError) {
      throw new AutomationError('tool_failed', `MCP tool "${this.name}" returned an error`)
    }
    return {
      content: result.content.map((item) => item.text),
    }
  }
}

export interface McpServerRegistration {
  readonly id: string
  readonly client: McpClient
}

export class McpServerRegistry {
  private readonly servers = new Map<string, { client: McpClient; tools: McpToolInfo[]; info?: McpServerInfo }>()

  async add(registration: McpServerRegistration): Promise<McpToolInfo[]> {
    if (this.servers.has(registration.id)) {
      throw new AutomationError('already_exists', `MCP server ${registration.id} is already registered`)
    }
    const info = await registration.client.initialize()
    const tools = await registration.client.listTools()
    this.servers.set(registration.id, { client: registration.client, tools, info })
    return tools
  }

  list(): { id: string; tools: readonly McpToolInfo[]; info?: McpServerInfo }[] {
    return [...this.servers.entries()].map(([id, server]) => ({
      id,
      tools: server.tools,
      ...(server.info === undefined ? {} : { info: server.info }),
    }))
  }

  async refresh(id: string): Promise<McpToolInfo[]> {
    const server = this.servers.get(id)
    if (!server) throw new AutomationError('not_found', `Unknown MCP server: ${id}`)
    const tools = await server.client.listTools()
    this.servers.set(id, { ...server, tools })
    return tools
  }

  adapters(): McpToolAdapter[] {
    const adapters: McpToolAdapter[] = []
    for (const server of this.servers.values()) {
      for (const tool of server.tools) adapters.push(new McpToolAdapter(server.client, tool))
    }
    return adapters
  }

  async call(serverId: string, toolName: string, args: unknown): Promise<McpToolResult> {
    const server = this.servers.get(serverId)
    if (!server) throw new AutomationError('not_found', `Unknown MCP server: ${serverId}`)
    if (!server.tools.some((tool) => tool.name === toolName)) {
      throw new AutomationError('not_found', `MCP server ${serverId} has no tool "${toolName}"`)
    }
    return server.client.callTool(toolName, args)
  }

  async closeAll(): Promise<void> {
    for (const server of this.servers.values()) await server.client.close()
    this.servers.clear()
  }
}

// ---------------------------------------------------------------------------
// Tool host (X7): expose H1BOT tools to external MCP clients
// ---------------------------------------------------------------------------

export interface McpToolHostOptions {
  readonly serverName: string
  readonly serverVersion?: string
  readonly tools: readonly HostedMcpTool[]
  readonly engine: ExecutionEngine
  readonly context: ExecutionContext
  readonly protocolVersion?: string
}

/**
 * A minimal MCP server: `initialize`, `tools/list` and `tools/call`. Every
 * `tools/call` is routed through the ExecutionEngine, so the permission engine
 * and the human-approval gate apply to external MCP clients too.
 */
export class McpToolHost {
  private readonly options: McpToolHostOptions
  private readonly tools: Map<string, HostedMcpTool>

  constructor(options: McpToolHostOptions) {
    this.options = options
    this.tools = new Map()
    for (const tool of options.tools) {
      if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(tool.name)) {
        throw new AutomationError('invalid_definition', `Hosted MCP tool name is invalid: ${tool.name}`)
      }
      if (this.tools.has(tool.name)) {
        throw new AutomationError('invalid_definition', `Hosted MCP tool "${tool.name}" is duplicated`)
      }
      this.tools.set(tool.name, tool)
    }
  }

  async handle(request: McpRequest, context: ExecutionContext = this.options.context): Promise<McpResponse> {
    const id = request.id ?? null
    if (request.jsonrpc !== '2.0') return rpcError(id, -32600, 'Expected JSON-RPC 2.0')
    switch (request.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: this.options.protocolVersion ?? MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: this.options.serverName,
              version: this.options.serverVersion ?? '0.0.0',
            },
          },
        }
      case 'notifications/initialized':
        return { jsonrpc: '2.0', id, result: {} }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [...this.tools.values()].map((tool) => ({
              name: tool.name,
              description: tool.description,
              ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
            })),
          },
        }
      case 'tools/call': {
        let params: Record<string, unknown>
        try {
          params = requireParams(request.params)
        } catch {
          return rpcError(id, -32602, 'Invalid tool call parameters')
        }
        const name = typeof params.name === 'string' ? params.name : ''
        const tool = this.tools.get(name)
        if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`)
        const result = await this.options.engine.tryExecute(
          { name: tool.adapter, input: params.arguments ?? {} },
          context,
        )
        const text = result.ok ? stableStringify(result.output) : (result.error ?? 'tool failed')
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: truncate(text, MAX_TOOL_TEXT) }],
            isError: !result.ok,
          },
        }
      }
      default:
        return rpcError(id, -32601, `Method not found: ${request.method}`)
    }
  }
}

/** Host any registered execution adapter as an MCP tool. */
export function hostedToolsFor(engine: ExecutionEngine): HostedMcpTool[] {
  const used = new Set<string>()
  return engine.names().map((adapter) => {
    const sanitised = adapter
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '_')
      .replace(/^[^a-z]+/, '')
    const base = sanitised === '' ? 'tool' : sanitised
    let name = base
    let suffix = 2
    while (used.has(name)) {
      name = `${base}_${suffix}`
      suffix += 1
    }
    used.add(name)
    return {
      name,
      description: `H1BOT ${adapter} tool`,
      adapter,
    }
  })
}
