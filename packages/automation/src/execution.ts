import type { PermissionContext, PermissionPort, ToolCall, ToolCallResult } from '@h1bot/contracts'
import { H1BotError } from '@h1bot/contracts'
import { AutomationError } from './errors.js'
import type {
  ExecutionContext,
  ToolAdapter,
  ToolExecutionOptions,
  IntegrationDefinition,
  IntegrationTool,
} from './types.js'
import type { IntegrationRegistry } from './integrations.js'
import type { SecretsPort } from '@h1bot/contracts'
import { getPath, isRecord, stableStringify, truncate, withTimeout } from './util.js'

const MAX_INPUT_STRING = 20_000
const MAX_RESPONSE_BYTES = 512 * 1024
const DEFAULT_TOOL_TIMEOUT_MS = 60_000

function invalid(message: string): never {
  throw new AutomationError('invalid_definition', message)
}

function requireRecord(input: unknown, label: string): Record<string, unknown> {
  if (!isRecord(input)) invalid(`${label} input must be an object`)
  return input
}

function readString(
  record: Record<string, unknown>,
  field: string,
  options: { readonly required?: boolean; readonly maxLength?: number } = {},
): string | undefined {
  const value = record[field]
  if (value === undefined || value === null) {
    if (options.required === false) return undefined
    invalid(`${field} is required`)
  }
  if (typeof value !== 'string' || value.trim() === '') invalid(`${field} must be a non-empty string`)
  const trimmed = value.trim()
  if (trimmed.length > (options.maxLength ?? MAX_INPUT_STRING)) invalid(`${field} is too long`)
  return trimmed
}

function readNumber(
  record: Record<string, unknown>,
  field: string,
  options: { readonly min: number; readonly max: number; readonly required?: boolean },
): number | undefined {
  const value = record[field]
  if (value === undefined || value === null) {
    if (options.required === false) return undefined
    invalid(`${field} is required`)
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${field} must be a finite number`)
  if (value < options.min || value > options.max) invalid(`${field} is out of range`)
  return value
}

export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '0.0.0.0' || host === '::1') return true
  if (
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.')
  ) {
    return true
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
  return false
}

// ---------------------------------------------------------------------------
// Browser execution (X4)
// ---------------------------------------------------------------------------

export type BrowserAction = 'open' | 'navigate' | 'click' | 'type' | 'extract' | 'screenshot' | 'close'

export interface BrowserPage {
  readonly pageId: string
  readonly url?: string
}

export interface BrowserActRequest {
  readonly action: Exclude<BrowserAction, 'open' | 'close'>
  readonly url?: string
  readonly selector?: string
  readonly text?: string
  readonly format?: 'text' | 'html'
}

/** Injected driver: the automation package does not ship a browser engine. */
export interface BrowserDriver {
  open(url: string, signal?: AbortSignal): Promise<BrowserPage>
  act(pageId: string, request: BrowserActRequest, signal?: AbortSignal): Promise<unknown>
  close(pageId: string): Promise<void>
}

export interface BrowserAdapterOptions {
  readonly driver: BrowserDriver
  readonly allowLocalhost?: boolean
  readonly timeoutMs?: number
}

function validateBrowserUrl(raw: string, allowLocalhost: boolean): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    invalid('browser.url must be an absolute URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') invalid('browser.url must be http(s)')
  if (url.username !== '' || url.password !== '') invalid('browser.url must not embed credentials')
  if (!allowLocalhost && isPrivateHostname(url.hostname)) invalid('browser.url must not target a local or private host')
  return url.toString()
}

export class BrowserAdapter implements ToolAdapter {
  readonly name = 'browser'
  private readonly options: BrowserAdapterOptions

  constructor(options: BrowserAdapterOptions) {
    this.options = options
  }

  async execute(input: unknown, _context: ExecutionContext, signal?: AbortSignal): Promise<unknown> {
    const record = requireRecord(input, 'browser')
    const action = readString(record, 'action', { required: true, maxLength: 40 }) as BrowserAction
    const allowLocalhost = this.options.allowLocalhost ?? false
    switch (action) {
      case 'open': {
        const url = validateBrowserUrl(readString(record, 'url', { required: true, maxLength: 4000 }) ?? '', allowLocalhost)
        return this.options.driver.open(url, signal)
      }
      case 'close': {
        const pageId = readString(record, 'pageId', { required: true, maxLength: 200 })
        await this.options.driver.close(pageId ?? '')
        return { closed: pageId }
      }
      case 'navigate': {
        const pageId = readString(record, 'pageId', { required: true, maxLength: 200 }) ?? ''
        const url = validateBrowserUrl(readString(record, 'url', { required: true, maxLength: 4000 }) ?? '', allowLocalhost)
        return this.options.driver.act(pageId, { action: 'navigate', url }, signal)
      }
      case 'click':
        return this.options.driver.act(readString(record, 'pageId', { required: true, maxLength: 200 }) ?? '', {
          action: 'click',
          selector: readString(record, 'selector', { required: true, maxLength: 1000 }),
        }, signal)
      case 'type':
        return this.options.driver.act(readString(record, 'pageId', { required: true, maxLength: 200 }) ?? '', {
          action: 'type',
          selector: readString(record, 'selector', { required: true, maxLength: 1000 }),
          text: readString(record, 'text', { required: true, maxLength: MAX_INPUT_STRING }),
        }, signal)
      case 'extract': {
        const format = record.format === 'html' ? 'html' : 'text'
        return this.options.driver.act(readString(record, 'pageId', { required: true, maxLength: 200 }) ?? '', {
          action: 'extract',
          ...(readString(record, 'selector', { required: false, maxLength: 1000 }) === undefined
            ? {}
            : { selector: readString(record, 'selector', { required: false, maxLength: 1000 }) }),
          format,
        }, signal)
      }
      case 'screenshot':
        return this.options.driver.act(readString(record, 'pageId', { required: true, maxLength: 200 }) ?? '', {
          action: 'screenshot',
        }, signal)
      default:
        invalid(`browser.action "${String(action)}" is not supported`)
    }
  }
}

// ---------------------------------------------------------------------------
// Computer execution (X4)
// ---------------------------------------------------------------------------

export type ComputerAction = 'click' | 'move' | 'type' | 'key' | 'scroll' | 'screenshot' | 'wait'

export interface ComputerActRequest {
  readonly action: Exclude<ComputerAction, 'screenshot'>
  readonly x?: number
  readonly y?: number
  readonly text?: string
  readonly key?: string
  readonly deltaY?: number
  readonly ms?: number
}

export interface ComputerScreenshot {
  readonly data: string
  readonly mimeType: string
}

/** Injected driver: screen geometry and OS input belong to the desktop shell. */
export interface ComputerDriver {
  screenshot(signal?: AbortSignal): Promise<ComputerScreenshot>
  act(request: ComputerActRequest, signal?: AbortSignal): Promise<unknown>
}

const KEY_PATTERN = /^[A-Za-z0-9+_.,:/ -]{1,50}$/

export class ComputerAdapter implements ToolAdapter {
  readonly name = 'computer'
  private readonly driver: ComputerDriver
  private readonly maxScreenshotBytes: number

  constructor(driver: ComputerDriver, options: { readonly maxScreenshotBytes?: number } = {}) {
    this.driver = driver
    this.maxScreenshotBytes = options.maxScreenshotBytes ?? 5 * 1024 * 1024
  }

  async execute(input: unknown, _context: ExecutionContext, signal?: AbortSignal): Promise<unknown> {
    const record = requireRecord(input, 'computer')
    const action = readString(record, 'action', { required: true, maxLength: 40 }) as ComputerAction
    if (action === 'screenshot') {
      const shot = await this.driver.screenshot(signal)
      if (typeof shot.data !== 'string' || shot.data.length > this.maxScreenshotBytes) {
        throw new AutomationError('tool_failed', 'Computer screenshot is too large')
      }
      return shot
    }
    switch (action) {
      case 'click':
      case 'move':
        return this.driver.act(
          {
            action,
            x: readNumber(record, 'x', { min: 0, max: 100_000 }) ?? 0,
            y: readNumber(record, 'y', { min: 0, max: 100_000 }) ?? 0,
          },
          signal,
        )
      case 'type':
        return this.driver.act(
          {
            action,
            text: readString(record, 'text', { required: true, maxLength: 10_000 }) ?? '',
          },
          signal,
        )
      case 'key': {
        const key = readString(record, 'key', { required: true, maxLength: 50 }) ?? ''
        if (!KEY_PATTERN.test(key)) invalid('computer.key contains unsupported characters')
        return this.driver.act({ action, key }, signal)
      }
      case 'scroll':
        return this.driver.act(
          {
            action,
            deltaY: readNumber(record, 'deltaY', { min: -100_000, max: 100_000 }) ?? 0,
          },
          signal,
        )
      case 'wait':
        return this.driver.act(
          { action, ms: Math.round(readNumber(record, 'ms', { min: 0, max: 30_000 }) ?? 0) },
          signal,
        )
      default:
        invalid(`computer.action "${String(action)}" is not supported`)
    }
  }
}

// ---------------------------------------------------------------------------
// API / integration execution (X4, X7)
// ---------------------------------------------------------------------------

export interface FetchResponseLike {
  readonly ok: boolean
  readonly status: number
  readonly headers?: { get(name: string): string | null }
  text(): Promise<string>
}

export type FetchLike = (
  url: string,
  init: {
    readonly method: string
    readonly headers: Readonly<Record<string, string>>
    readonly body?: string
    readonly signal?: AbortSignal
  },
) => Promise<FetchResponseLike>

const defaultFetch: FetchLike = async (url, init) => {
  const response = await globalThis.fetch(url, init as RequestInit)
  return response as unknown as FetchResponseLike
}

export interface ApiAdapterOptions {
  readonly integrations: IntegrationRegistry
  readonly secrets?: SecretsPort
  /** Extra host allow-list. When absent every public https host is allowed. */
  readonly allowedHosts?: readonly string[]
  readonly fetch?: FetchLike
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
}

export interface ApiCallInput {
  readonly integrationId: string
  readonly tool: string
  readonly values?: Readonly<Record<string, string>>
  readonly body?: unknown
}

const FORBIDDEN_STATIC_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'host', 'content-length'])

function interpolateTemplate(value: unknown, values: Readonly<Record<string, string>>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
      const replacement = values[name] ?? ''
      return replacement
    })
  }
  if (Array.isArray(value)) return value.map((item) => interpolateTemplate(item, values))
  if (isRecord(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) result[key] = interpolateTemplate(item, values)
    return result
  }
  return value
}

function fillUrl(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const value = values[name]
    if (value === undefined || value === '') invalid(`integration value "${name}" is required`)
    return encodeURIComponent(value)
  })
}

function hostAllowed(hostname: string, allowedHosts: readonly string[] | undefined): boolean {
  if (allowedHosts === undefined) return true
  return allowedHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))
}

export class ApiAdapter implements ToolAdapter {
  readonly name = 'api'
  private readonly options: ApiAdapterOptions

  constructor(options: ApiAdapterOptions) {
    this.options = options
  }

  async execute(input: unknown, _context: ExecutionContext, signal?: AbortSignal): Promise<unknown> {
    const record = requireRecord(input, 'api')
    const integrationId = readString(record, 'integrationId', { required: true, maxLength: 128 }) ?? ''
    const toolName = readString(record, 'tool', { required: true, maxLength: 128 }) ?? ''
    const rawValues = record.values
    const values: Record<string, string> = {}
    if (rawValues !== undefined) {
      if (!isRecord(rawValues)) invalid('api.values must be an object of strings')
      for (const [key, value] of Object.entries(rawValues)) {
        if (typeof value !== 'string') invalid(`api.values.${key} must be a string`)
        if (value.length > MAX_INPUT_STRING) invalid(`api.values.${key} is too long`)
        values[key] = value
      }
    }
    const { integration, tool } = this.options.integrations.resolveTool(integrationId, toolName)
    const url = this.buildUrl(tool, values)
    const headers = this.buildHeaders(tool, integration)
    let credential: string | undefined
    if (integration.auth === 'api_key') {
      credential = await this.readSecret(integration)
      headers[tool.secretHeader ?? 'Authorization'] = credential
    }
    if (record.body !== undefined && tool.method === 'GET') invalid('api.body is not allowed on GET calls')
    const body =
      record.body !== undefined
        ? JSON.stringify(record.body)
        : tool.bodyTemplate === undefined
          ? undefined
          : JSON.stringify(interpolateTemplate(tool.bodyTemplate, values))
    if (body !== undefined && !('Content-Type' in headers)) headers['Content-Type'] = 'application/json'

    const fetchFn = this.options.fetch ?? defaultFetch
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    let response: FetchResponseLike
    try {
      response = await withTimeout(
        fetchFn(url, {
          method: tool.method,
          headers,
          ...(body === undefined ? {} : { body }),
          ...(signal === undefined ? {} : { signal }),
        }),
        timeoutMs,
        `api:${integrationId}.${toolName}`,
        signal,
      )
    } catch (error) {
      if (error instanceof H1BotError) throw error
      throw new AutomationError('tool_failed', `Integration call ${integrationId}.${toolName} failed`)
    }
    const text = truncate(await response.text(), this.options.maxResponseBytes ?? MAX_RESPONSE_BYTES)
    const scrubbed = scrubCredential(text, credential)
    if (!response.ok) {
      throw new AutomationError('tool_failed', `Integration call ${integrationId}.${toolName} returned ${response.status}`)
    }
    try {
      return { status: response.status, body: JSON.parse(scrubbed) as unknown }
    } catch {
      return { status: response.status, body: scrubbed }
    }
  }

  private buildUrl(tool: IntegrationTool, values: Readonly<Record<string, string>>): string {
    const url = fillUrl(tool.urlTemplate, values)
    const parsed = new URL(url)
    if (!hostAllowed(parsed.hostname, this.options.allowedHosts)) {
      throw new AutomationError('execution_denied', `Integration host ${parsed.hostname} is not allow-listed`)
    }
    if (isPrivateHostname(parsed.hostname)) {
      throw new AutomationError('execution_denied', 'Integration host resolves to a local address')
    }
    return url
  }

  private buildHeaders(tool: IntegrationTool, integration: IntegrationDefinition): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    for (const [name, value] of Object.entries(tool.headers ?? {})) {
      if (FORBIDDEN_STATIC_HEADERS.has(name.toLowerCase())) {
        throw new AutomationError('invalid_definition', `Integration header "${name}" must come from SecretsPort`)
      }
      headers[name] = value
    }
    if (integration.auth === 'none' && tool.secretHeader !== undefined) {
      throw new AutomationError('invalid_definition', 'A tool secret header needs api_key auth')
    }
    return headers
  }

  private async readSecret(integration: IntegrationDefinition): Promise<string> {
    if (!this.options.secrets || integration.secretKey === undefined) {
      throw new AutomationError(
        'integration_not_configured',
        `Integration ${integration.id} has no credential configured`,
      )
    }
    const secret = await this.options.secrets.get(integration.secretKey)
    if (secret === null || secret === '') {
      throw new AutomationError(
        'integration_not_configured',
        `Integration ${integration.id} has no credential in the secret store`,
      )
    }
    return /^Bearer\s/i.test(secret) ? secret : `Bearer ${secret}`
  }
}

function scrubCredential(text: string, credential: string | undefined): string {
  if (credential === undefined) return text
  const bare = credential.replace(/^Bearer\s/i, '')
  if (bare.length < 8) return text
  return text.split(bare).join('[redacted]')
}

// ---------------------------------------------------------------------------
// Execution engine
// ---------------------------------------------------------------------------

export interface ExecutionEngineOptions {
  readonly permission: PermissionPort
  readonly defaultTimeoutMs?: number
}

/**
 * Every browser, computer, API and MCP tool call goes through this engine: the
 * permission engine decides, a human is asked when required, and only then is
 * the adapter invoked. The engine never logs input or output.
 */
export class ExecutionEngine {
  private readonly adapters = new Map<string, ToolAdapter>()
  private readonly permission: PermissionPort
  private readonly defaultTimeoutMs: number

  constructor(options: ExecutionEngineOptions) {
    this.permission = options.permission
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
  }

  register(adapter: ToolAdapter): void {
    if (adapter.name.trim() === '') invalid('Tool adapter name is required')
    if (this.adapters.has(adapter.name)) {
      throw new AutomationError('already_exists', `Tool adapter ${adapter.name} is already registered`)
    }
    this.adapters.set(adapter.name, adapter)
  }

  has(name: string): boolean {
    return this.adapters.has(name)
  }

  names(): string[] {
    return [...this.adapters.keys()]
  }

  async execute(call: ToolCall, context: ExecutionContext, options: ToolExecutionOptions = {}): Promise<unknown> {
    const adapter = this.adapters.get(call.name)
    if (!adapter) {
      throw new AutomationError('tool_unavailable', `No executor is registered for tool "${call.name}"`, {
        tool: call.name,
      })
    }
    if (options.skipPermission !== true) {
      const permissionContext: PermissionContext = {
        botId: context.botId,
        taskId: context.taskId,
        workspaceDir: context.workspaceDir,
        level: context.permissionLevel,
      }
      const decision = await this.permission.check(permissionContext, call)
      if (decision === 'deny') {
        throw new AutomationError('execution_denied', `The permission engine denied tool "${call.name}"`)
      }
      if (decision === 'ask') {
        const approval = await this.permission.requestApproval(
          permissionContext,
          call,
          `Automation tool "${call.name}" needs human approval`,
        )
        if (approval.outcome !== 'approved') {
          throw new AutomationError('approval_rejected', `A human rejected tool "${call.name}"`)
        }
      }
    }
    try {
      return await withTimeout(
        adapter.execute(call.input, context, options.signal),
        options.timeoutMs ?? this.defaultTimeoutMs,
        `tool:${call.name}`,
        options.signal,
      )
    } catch (error) {
      if (error instanceof H1BotError) throw error
      const message = error instanceof Error ? error.message : ''
      if (message.includes('timed out')) {
        throw new AutomationError('tool_timeout', `Tool "${call.name}" timed out`)
      }
      throw new AutomationError('tool_failed', `Tool "${call.name}" failed`)
    }
  }

  /** Contract-shaped result for hosts (MCP) that must not throw. */
  async tryExecute(
    call: ToolCall,
    context: ExecutionContext,
    options: ToolExecutionOptions = {},
  ): Promise<ToolCallResult> {
    try {
      const output = await this.execute(call, context, options)
      return { ok: true, output }
    } catch (error) {
      const code = error instanceof AutomationError ? error.code : 'tool_failed'
      return { ok: false, error: `[${code}] ${error instanceof Error ? error.message : 'tool failed'}` }
    }
  }
}

/** Read a value from an adapter result without trusting its shape. */
export function resultString(value: unknown, path = 'text'): string | undefined {
  const found = getPath(value, path)
  return typeof found === 'string' ? found : undefined
}

/** Stable fingerprint of adapter input, for audit-free idempotency keys. */
export function toolCallFingerprint(call: ToolCall): string {
  return stableStringify({ name: call.name, input: call.input })
}
