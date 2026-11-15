import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync, statSync } from 'node:fs'
import { hostname } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import {
  APPROVAL_STATUSES,
  isAutonomyLevel,
  isH1BotError,
  type ApprovalOutcome,
  type ApprovalStatus,
  type BrowserAction,
  type EventEnvelope,
  type ModelRef,
  type PermissionLevel,
  type PolicyPlanStep,
  type TaskState,
} from '@h1bot/contracts'
import { OPENAI_COMPATIBLE_PROVIDER_ID } from '@h1bot/harness-adapter'
import {
  isInternalSecretName,
  type DurableRuntime,
  type RecoveryReport,
  type RuntimeTask,
  type TodoInput,
} from '@h1bot/runtime'
import {
  Redactor,
  SafetyError,
  UI_CONTENT_SECURITY_POLICY,
  isPermissionLevel,
  validateSecretKey,
  validateSecretValue,
  type LocalApiGuard,
} from '@h1bot/safety'
import type { SecretsPort } from '@h1bot/contracts'
import { SECRET_KEYS } from '@h1bot/contracts'
import type { AutomationEvent, RunnerSpec, TaskTemplate, WorkflowInput } from '@h1bot/automation'
import { ApprovalBroker, type ApprovalView } from './approvals.js'
import type { AutomationEventFeed, AutomationService, RoutineView, TriggerDraft } from './automation.js'
import type { BrowserService } from './browser.js'
import { CheckpointService } from './checkpoints.js'
import { linkConfig, type LinkConfig, type ServerConfig } from './config.js'
import { ControlPlaneError } from './control-plane.js'
import { buildDiagnostics } from './diagnostics.js'
import { EntitlementService } from './entitlement.js'
import { badRequest, conflict, LocalServerError, notFound, planBlocked } from './errors.js'
import type { DevicePairingService, PairDeviceInput } from './pairing-service.js'
import type { SettingsStore } from './settings.js'
import { UNCONFIGURED_MODEL, checkModelReady, testModelConnection } from './settings.js'
import type { TranscriptionService } from './transcription.js'
import { RuntimeEventHub } from './event-hub.js'
import { inspectLock } from './instance-lock.js'
import { handleMemoryRoute } from './memory-routes.js'
import {
  toAccountView,
  toBotView,
  toTaskSummary,
  type BotView,
  type DiagnosticsExport,
  type ServerInfo,
  type TaskDetail,
  type TaskSummary,
} from './views.js'
import type { BotWorkspaceStore } from './workspace-store.js'
import type { HarnessBridge } from './bridge.js'
import { readWorkspaceTree } from './workspace-tree.js'

/**
 * The loopback HTTP/SSE API (H7, G4, G6–G8, V1–V4, A7).
 *
 * Requests arrive only from the app on this machine: every one passes the S6
 * guard (launch token, loopback Host with port, declared origin, JSON bodies).
 * Responses are JSON; the two stream endpoints speak server-sent events.
 */

export interface LocalServerOptions {
  readonly config: ServerConfig
  readonly runtime: DurableRuntime
  readonly secrets: SecretsPort
  readonly guard: LocalApiGuard
  readonly entitlement: EntitlementService
  readonly hub: RuntimeEventHub
  readonly approvals: ApprovalBroker
  readonly automation: AutomationService
  readonly browser: BrowserService
  readonly workspaceStore: BotWorkspaceStore
  readonly pairing: DevicePairingService
  readonly settings: SettingsStore
  readonly recovery: RecoveryReport | null
  readonly startedAt: number
  readonly getPort: () => number
  /** Shared redactor; a dev `.env` source pre-loads its key and base URL. */
  readonly redactor?: Redactor
  /** Durable approvals, budgets, take-over and sandbox (WP-H). */
  readonly harness?: HarnessBridge
  readonly now?: () => number
  readonly logger?: (line: string) => void
  /** Injected `fetch` for the Test connection call (tests); defaults to global. */
  readonly fetchImpl?: typeof fetch
  /** Push-to-talk (D15); absent means the two routes do not exist. */
  readonly transcription?: TranscriptionService | null
}

/**
 * Bot and task models come from Settings, never from a built-in vendor default
 * (F4). A bot created before any model is configured stores the placeholder
 * `UNCONFIGURED_MODEL`; task start is then refused with a clear state instead of
 * a fatal run failure.
 */
const MAX_EVENT_HISTORY = 200

interface JsonObject {
  readonly [key: string]: unknown
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function optionalStr(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function parseModel(value: unknown): ModelRef | null {
  if (!isObject(value)) return null
  const provider = str(value.provider)
  const model = str(value.model)
  if (provider === null || model === null) return null
  return { provider, model }
}

function parsePermission(value: unknown): PermissionLevel | null {
  return typeof value === 'string' && isPermissionLevel(value) ? value : null
}

function parsePlatform(value: unknown): 'windows' | 'macos' | 'linux' | null {
  return value === 'windows' || value === 'macos' || value === 'linux' ? value : null
}

function currentPlatform(): 'windows' | 'macos' | 'linux' {
  if (process.platform === 'darwin') return 'macos'
  if (process.platform === 'linux') return 'linux'
  return 'windows'
}

/** A default the user can rename later; the OS host name, never a secret. */
function defaultDeviceName(): string {
  const name = hostname().trim()
  return name === '' ? 'This computer' : name.slice(0, 80)
}

function parseState(value: unknown): TaskState | null {
  return typeof value === 'string' &&
    ['queued', 'running', 'waiting_approval', 'paused', 'failed', 'cancelled', 'done'].includes(value)
    ? (value as TaskState)
    : null
}

function parseTodos(value: unknown): TodoInput[] | undefined {
  if (!Array.isArray(value)) return undefined
  const todos: TodoInput[] = []
  for (const item of value) {
    if (!isObject(item)) throw badRequest('invalid_todos', 'Each todo needs a title.')
    const title = str(item.title)
    if (title === null) throw badRequest('invalid_todos', 'Each todo needs a title.')
    const detail = optionalStr(item.detail)
    const status = optionalStr(item.status)
    todos.push({
      title,
      ...(optionalStr(item.id) === undefined ? {} : { id: item.id as string }),
      ...(detail === undefined ? {} : { detail }),
      ...(status === 'pending' || status === 'in_progress' || status === 'done' || status === 'skipped'
        ? { status }
        : {}),
    })
  }
  return todos
}

/**
 * Decode the base64 audio the renderer sends. The loopback guard already caps
 * the JSON body; this rejects anything that is not plain base64 before the
 * bytes reach the provider.
 */
function decodeAudio(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest('invalid_audio', 'A recording is required.')
  }
  const text = value.trim()
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw badRequest('invalid_audio', 'That recording is not valid base64 audio.')
  }
  return new Uint8Array(Buffer.from(text, 'base64'))
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', String(Buffer.byteLength(text, 'utf8')))
  res.end(text)
}

function parseRunner(value: unknown, fallbackModel: ModelRef): RunnerSpec {
  if (!isObject(value)) {
    throw badRequest('invalid_runner', 'A workflow needs a runner.')
  }
  const botId = str(value.botId)
  const workspaceDir = str(value.workspaceDir)
  if (botId === null || workspaceDir === null) {
    throw badRequest('invalid_runner', 'A workflow runner needs a bot and a workspace folder.')
  }
  const permissionLevel = parsePermission(value.permissionLevel)
  if (permissionLevel === null) {
    throw badRequest('invalid_permission_level', 'That permission level is not recognised.')
  }
  return { botId, workspaceDir, permissionLevel, model: parseModel(value.model) ?? fallbackModel }
}

function automationEventRoute(
  res: ServerResponse,
  feed: AutomationEventFeed,
  subscribe: (handler: (event: AutomationEvent) => void) => () => void,
): void {
  res.statusCode = 200
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('connection', 'keep-alive')
  res.setHeader('x-accel-buffering', 'no')
  res.write(': connected\n\n')
  for (const event of feed.list()) {
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  const unsubscribe = subscribe((event) => {
    if (res.writableEnded) return
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  })
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, 15_000)
  if (typeof keepAlive.unref === 'function') keepAlive.unref()
  const cleanup = (): void => {
    clearInterval(keepAlive)
    unsubscribe()
  }
  res.on('close', cleanup)
  res.on('error', cleanup)
}

function browserLiveRoute(res: ServerResponse, browser: BrowserService, botId: string): void {
  res.statusCode = 200
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('connection', 'keep-alive')
  res.setHeader('x-accel-buffering', 'no')
  res.write(': connected\n\n')
  const unsubscribe = browser.subscribe(botId, (frame) => {
    if (res.writableEnded) return
    res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`)
  })
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, 15_000)
  if (typeof keepAlive.unref === 'function') keepAlive.unref()
  const cleanup = (): void => {
    clearInterval(keepAlive)
    unsubscribe()
  }
  res.on('close', cleanup)
  res.on('error', cleanup)
}

const BROWSER_REF_PATTERN = /^e\d{1,4}$/
const BROWSER_KEY_PATTERN = /^[A-Za-z0-9+_.,:/ -]{1,20}$/

/** Validate the small browser action vocabulary; reject anything else. */
function parseBrowserAction(value: unknown): BrowserAction {
  if (!isObject(value)) throw badRequest('invalid_browser_action', 'A browser action is required.')
  const kind = str(value.kind)
  switch (kind) {
    case 'navigate': {
      const url = str(value.url)
      if (url === null) throw badRequest('invalid_browser_action', 'A navigation needs a URL.')
      return { kind: 'navigate', url }
    }
    case 'click': {
      const ref = str(value.ref)
      if (ref === null || !BROWSER_REF_PATTERN.test(ref)) {
        throw badRequest('invalid_browser_action', 'A click needs an element reference from the last snapshot.')
      }
      return { kind: 'click', ref }
    }
    case 'type': {
      const ref = str(value.ref)
      if (ref === null || !BROWSER_REF_PATTERN.test(ref)) {
        throw badRequest('invalid_browser_action', 'Typing needs an element reference from the last snapshot.')
      }
      if (typeof value.text !== 'string' || value.text.length > 10_000) {
        throw badRequest('invalid_browser_action', 'Typing needs text up to 10000 characters.')
      }
      return { kind: 'type', ref, text: value.text }
    }
    case 'press': {
      const key = str(value.key)
      if (key === null || !BROWSER_KEY_PATTERN.test(key)) {
        throw badRequest('invalid_browser_action', 'That key is not supported.')
      }
      return { kind: 'press', key }
    }
    case 'scroll': {
      const dy = typeof value.dy === 'number' ? value.dy : Number.NaN
      if (!Number.isFinite(dy) || Math.abs(dy) > 10_000) {
        throw badRequest('invalid_browser_action', 'A scroll needs a distance up to 10000 pixels.')
      }
      return { kind: 'scroll', dy: Math.trunc(dy) }
    }
    case 'wait': {
      const ms = typeof value.ms === 'number' ? value.ms : Number.NaN
      if (!Number.isFinite(ms) || ms < 0 || ms > 30_000) {
        throw badRequest('invalid_browser_action', 'A wait needs 0 to 30000 milliseconds.')
      }
      return { kind: 'wait', ms: Math.trunc(ms) }
    }
    default:
      throw badRequest('invalid_browser_action', 'That browser action is not supported.')
  }
}

function parseTakeoverHolder(value: unknown): { readonly id: string; readonly kind: 'user' | 'agent'; readonly label?: string } {
  if (!isObject(value)) return { id: 'local-user', kind: 'user', label: 'This window' }
  const id = str(value.id) ?? 'local-user'
  const label = str(value.label)
  return {
    id: id.slice(0, 200),
    kind: value.kind === 'agent' ? 'agent' : 'user',
    ...(label === null ? {} : { label: label.slice(0, 80) }),
  }
}

function errorBody(code: string, message: string, kind?: string): unknown {
  return { error: { code, message, ...(kind === undefined ? {} : { kind }) } }
}

function sendError(
  res: ServerResponse,
  error: unknown,
  logger?: (line: string) => void,
  redactor?: Redactor,
): void {
  const clean = (message: string): string =>
    redactor === undefined ? message : redactor.redactText(message)
  if (error instanceof LocalServerError) {
    sendJson(res, error.status, errorBody(error.code, clean(error.message)))
    return
  }
  if (error instanceof ControlPlaneError) {
    sendJson(res, 502, errorBody(error.code, clean(error.message)))
    return
  }
  if (error instanceof SafetyError) {
    sendJson(res, 400, errorBody(error.safetyCode, clean(error.message)))
    return
  }
  if (isH1BotError(error)) {
    sendJson(
      res,
      error.kind === 'needs_approval' ? 409 : 400,
      errorBody(error.code, clean(error.message), error.kind),
    )
    return
  }
  const message = clean(error instanceof Error ? error.message : String(error))
  logger?.(`request failed: ${message}`)
  sendJson(res, 500, errorBody('internal_error', 'The local server could not complete that request.'))
}

async function readBodyText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    total += buffer.length
    if (total > 8 * 1024 * 1024) throw badRequest('body_too_large', 'That request body is too large.')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(req: IncomingMessage): Promise<JsonObject> {
  const text = await readBodyText(req)
  if (text === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw badRequest('invalid_json', 'The request body is not valid JSON.')
  }
  if (!isObject(parsed)) throw badRequest('invalid_json', 'The request body must be a JSON object.')
  return parsed
}

function approvalToDetail(approval: ApprovalView): TaskDetail['approvals'][number] {
  return {
    id: approval.id,
    requestId: approval.requestId,
    toolCall: approval.toolCall,
    reason: approval.reason,
    ...(approval.outcome === undefined ? {} : { outcome: approval.outcome }),
    createdAt: approval.createdAt,
    ...(approval.decidedAt === undefined ? {} : { resolvedAt: approval.decidedAt }),
  }
}

function eventRoute(
  res: ServerResponse,
  backlog: readonly EventEnvelope[],
  subscribe: (handler: (event: EventEnvelope) => void) => () => void,
  close: () => void,
): void {
  res.statusCode = 200
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('connection', 'keep-alive')
  res.setHeader('x-accel-buffering', 'no')
  res.write(': connected\n\n')
  for (const event of backlog) {
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  const unsubscribe = subscribe((event) => {
    if (res.writableEnded) return
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  })
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, 15_000)
  if (typeof keepAlive.unref === 'function') keepAlive.unref()
  const cleanup = (): void => {
    clearInterval(keepAlive)
    unsubscribe()
    close()
  }
  res.on('close', cleanup)
  res.on('error', cleanup)
}

function eventIds(runtime: DurableRuntime, taskId: string, since: number): Promise<EventEnvelope[]> {
  return runtime.history(taskId, since)
}

const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
}

function readUiFileBytes(file: string): { body: Buffer; type: string } | null {
  try {
    return { body: readFileSync(file), type: STATIC_CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' }
  } catch {
    return null
  }
}

/**
 * The built desktop UI, served on the API's own origin (S7/S9).
 *
 * The local API refuses cross-origin browser calls and CORS preflights outright,
 * so the window must load the renderer from this server rather than from
 * `file://` (whose opaque origin the guard rejects). Static files need no launch
 * token — a browser will not attach one to `<script>` or `<link>` requests — but
 * every `/api` route still does.
 *
 * Returns the bytes to send, or null when this server has no UI or the path
 * cannot be resolved inside it.
 */
function readUiFile(root: string | null, pathname: string, method: string): { body: Buffer; type: string } | null {
  if (root === null || (method !== 'GET' && method !== 'HEAD')) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const directory = resolve(root)
  const target = resolve(directory, `.${decoded === '' ? '/' : decoded}`)
  if (target !== directory && !target.startsWith(directory + sep)) return null

  try {
    if (statSync(target).isDirectory()) return readUiFileBytes(join(target, 'index.html'))
    return readUiFileBytes(target)
  } catch {
    // An unknown path with no extension is a client-side route: hand it the SPA
    // shell. A missing asset stays a 404 instead of returning HTML for a script.
    return extname(decoded) === '' ? readUiFileBytes(join(directory, 'index.html')) : null
  }
}


export function createRequestHandler(
  options: LocalServerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  const now = options.now ?? (() => Date.now())
  const redactor = options.redactor ?? new Redactor()
  const responseHeaders = options.guard.responseHeaders()
  const checkpointService = new CheckpointService(options.runtime)

  const serverInfo = (): ServerInfo => {
    const port = options.getPort()
    return {
      version: options.config.version,
      pid: process.pid,
      port,
      host: options.config.host,
      startedAt: options.startedAt,
      uptimeMs: Math.max(0, now() - options.startedAt),
      dbPath: options.config.dbPath,
    }
  }

  const workspaceDirFor = (botId: string): string =>
    options.workspaceStore.get(botId) ?? options.workspaceStore.resolveFor(botId, null)

  /**
   * The model a new bot inherits: the one saved in Settings, or a neutral empty
   * reference when nothing is configured. The empty reference is only stored as
   * a placeholder — `checkModelReady` refuses to start a task until the user
   * configures a model (S10 run 2, F4).
   */
  const effectiveModel = (): ModelRef => options.settings.readAll().model ?? UNCONFIGURED_MODEL

  /**
   * `GET /api/settings`. The endpoint and model name are not secrets and come
   * back as stored; the API key never does — only whether one is saved, which is
   * all the UI needs to label the field (F4).
   */
  const settingsView = async (): Promise<Record<string, unknown>> => {
    const current = options.settings.readAll()
    const provider = current.model?.provider ?? OPENAI_COMPATIBLE_PROVIDER_ID
    return {
      endpoint: current.endpoint,
      modelEndpoint: current.modelEndpoint,
      model: current.model,
      permissionLevel: current.permissionLevel,
      hasKey: await options.secrets.has(SECRET_KEYS.modelApiKey(provider)),
    }
  }

  /** Automation is paid and account-scoped: an unpaired computer fails closed. */
  const automationAccount = (): string => {
    const accountId = options.entitlement.accountId
    if (accountId === null) {
      throw planBlocked('account_required', 'Pair this computer with an account to use automation.')
    }
    return accountId
  }

  const botView = (bot: { id: string; name: string; permissionLevel: PermissionLevel; model: ModelRef; instructions?: string; updatedAt: number; createdAt: number }, tasks: readonly RuntimeTask[]): BotView =>
    toBotView(
      {
        id: bot.id,
        name: bot.name,
        permissionLevel: bot.permissionLevel,
        model: bot.model,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
        ...(bot.instructions === undefined ? {} : { instructions: bot.instructions }),
      },
      tasks,
      workspaceDirFor(bot.id),
    )

  const listBotViews = async (): Promise<BotView[]> => {
    const tasks = await options.runtime.listTasks()
    return (await options.runtime.listBots()).map((bot) => toBotView(bot, tasks, workspaceDirFor(bot.id)))
  }

  /**
   * DECISIONS (1): after the trial ends the account falls back to Free. If more
   * bots exist than the plan allows, the oldest `botLimit` stay writable and the
   * rest are read-only; nothing is deleted and every task stays readable.
   */
  const botIsWritable = async (botId: string): Promise<boolean> => {
    const snapshot = await options.entitlement.snapshot()
    const entitlement = snapshot.entitlement
    if (entitlement === null) return true
    const bots = await options.runtime.listBots()
    if (bots.length <= entitlement.botLimit) return true
    const writable = new Set(bots.slice(0, Math.max(0, entitlement.botLimit)).map((bot) => bot.id))
    return writable.has(botId)
  }

  const requireWritableBot = async (botId: string): Promise<void> => {
    if (await botIsWritable(botId)) return
    const snapshot = await options.entitlement.snapshot()
    const limit = snapshot.entitlement?.botLimit ?? 0
    throw planBlocked(
      'bot_read_only',
      `Your plan allows ${limit} bots. This bot is read-only; its history is still available.`,
    )
  }

  const accountView = async () => {
    const plan = await options.entitlement.snapshot()
    return toAccountView(plan.account, plan.devices)
  }

  const taskDetail = async (taskId: string): Promise<TaskDetail> => {
    const task = await options.runtime.getTask(taskId)
    if (task === null) throw notFound('unknown_task', 'That task does not exist.')
    const [steps, checkpoints, durableApprovals] = await Promise.all([
      options.runtime.listSteps(taskId),
      options.runtime.listCheckpoints(taskId),
      options.runtime.listApprovals(taskId),
    ])
    const fromGate = options.approvals.list({ taskId }).map(approvalToDetail)
    const seen = new Set(fromGate.map((approval) => approval.requestId))
    const fromRuntime = durableApprovals
      .filter((approval) => !seen.has(approval.requestId))
      .map((approval) => ({
        id: approval.id,
        requestId: approval.requestId,
        toolCall: {
          name: approval.toolCall.name,
          input: redactor.redact(approval.toolCall.input),
        },
        reason: approval.reason,
        ...(approval.outcome === undefined ? {} : { outcome: approval.outcome }),
        createdAt: approval.createdAt,
        ...(approval.resolvedAt === undefined ? {} : { resolvedAt: approval.resolvedAt }),
      }))
    return {
      ...toTaskSummary(task),
      progress: options.runtime.getProgress(taskId),
      steps,
      checkpoints: checkpoints.map((checkpoint) => ({
        id: checkpoint.id,
        ...(checkpoint.label === undefined ? {} : { label: checkpoint.label }),
        createdAt: checkpoint.createdAt,
      })),
      approvals: [...fromGate, ...fromRuntime],
    }
  }

  const startTask = async (taskId: string): Promise<RuntimeTask> => {
    void options.runtime.runTask(taskId).catch((error: unknown) => {
      options.logger?.(`task ${taskId} stopped: ${error instanceof Error ? error.message : String(error)}`)
    })
    // `runTask` enters `running` synchronously before its first await, so the
    // answer describes the state the caller is about to observe.
    const task = await options.runtime.getTask(taskId)
    if (task === null) throw notFound('unknown_task', 'That task does not exist.')
    return task
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    for (const [name, value] of Object.entries(responseHeaders)) res.setHeader(name, value)

    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    const method = (req.method ?? 'GET').toUpperCase()
    const parts = path.split('/').filter((part) => part !== '')
    const query = url.searchParams

    if (parts[0] !== 'api') {
      const asset = readUiFile(options.config.rendererDir, path, method)
      if (asset === null) {
        throw notFound('unknown_route', 'That route does not exist.')
      }
      // The API's `default-src 'none'` policy would blank the window.
      res.setHeader('content-security-policy', UI_CONTENT_SECURITY_POLICY)
      res.setHeader('content-type', asset.type)
      res.statusCode = 200
      res.end(asset.body)
      return
    }

    const decision = options.guard.check(req)
    if (!decision.ok) {
      sendJson(res, decision.status, errorBody(decision.code, decision.message))
      return
    }

    const route = parts.slice(1)

    // ------------------------------------------------------------------ meta
    if (route.length === 1 && route[0] === 'health' && method === 'GET') {
      sendJson(res, 200, { ok: true, ...serverInfo(), lock: inspectLock(options.config.lockPath) })
      return
    }
    if (route.length === 1 && route[0] === 'config' && method === 'GET') {
      sendJson(res, 200, {
        server: serverInfo(),
        links: linkConfig(options.config.websiteUrl),
        accountId: options.entitlement.accountId,
      })
      return
    }
    if (route.length === 1 && route[0] === 'links' && method === 'GET') {
      sendJson(res, 200, linkConfig(options.config.websiteUrl))
      return
    }
    if (route.length === 1 && route[0] === 'bootstrap' && method === 'GET') {
      const [plan, bots, tasks] = await Promise.all([
        options.entitlement.snapshot({ fresh: query.get('fresh') === '1' }),
        listBotViews(),
        options.runtime.listTasks(),
      ])
      const events: Record<string, readonly EventEnvelope[]> = {}
      for (const task of tasks) {
        try {
          events[task.id] = (await options.runtime.history(task.id)).slice(-MAX_EVENT_HISTORY)
        } catch {
          events[task.id] = []
        }
      }
      const accountId = options.entitlement.accountId
      let routines: RoutineView[] = []
      if (accountId !== null && plan.entitlement?.features.automation === true) {
        try {
          routines = await options.automation.routines(accountId)
        } catch {
          // A gate failure must not break bootstrap; the panel then shows none.
          routines = []
        }
      }
      sendJson(res, 200, {
        server: serverInfo(),
        account: toAccountView(plan.account, plan.devices),
        entitlement: plan.entitlement,
        plan,
        connectivity: options.entitlement.connectivity(),
        links: linkConfig(options.config.websiteUrl),
        bots,
        tasks: tasks.map(toTaskSummary),
        events,
        approvals: options.approvals.pending(),
        recovery: options.recovery,
        ...(plan.entitlement?.features.automation === true && accountId !== null ? { routines } : {}),
      })
      return
    }
    if (route.length === 1 && route[0] === 'account' && method === 'GET') {
      sendJson(res, 200, await accountView())
      return
    }
    if (route.length === 1 && route[0] === 'entitlement' && method === 'GET') {
      const plan = await options.entitlement.snapshot({ fresh: query.get('fresh') === '1' })
      sendJson(res, 200, plan)
      return
    }
    if (route.length === 1 && route[0] === 'connectivity' && method === 'GET') {
      sendJson(res, 200, options.entitlement.connectivity())
      return
    }

    // ------------------------------------------------------------------ bots
    if (route.length === 1 && route[0] === 'bots' && method === 'GET') {
      sendJson(res, 200, await listBotViews())
      return
    }
    if (route.length === 1 && route[0] === 'bots' && method === 'POST') {
      const body = await readJson(req)
      const name = str(body.name)
      if (name === null) throw badRequest('invalid_bot_name', 'A bot needs a name.')
      const permissionLevel = body.permissionLevel === undefined ? null : parsePermission(body.permissionLevel)
      if (body.permissionLevel !== undefined && permissionLevel === null) {
        throw badRequest('invalid_permission_level', 'That permission level is not recognised.')
      }
      const requested = str(body.workspaceDir)
      if (requested !== null && !/^(?:[A-Za-z]:[\\/]|\/)/.test(requested)) {
        throw badRequest('invalid_workspace', 'A bot workspace must be an absolute folder path.')
      }
      const localBots = (await options.runtime.listBots()).length
      const check = await options.entitlement.checkCreateBot(localBots)
      if (!check.allowed) throw planBlocked(check.code ?? 'plan_blocked', check.reason ?? 'Your plan does not allow another bot.')
      const bot = await options.runtime.createBot(
        {
          name,
          ...(optionalStr(body.instructions) === undefined ? {} : { instructions: body.instructions as string }),
          ...(permissionLevel === null ? {} : { permissionLevel }),
          model: parseModel(body.model) ?? effectiveModel(),
        },
        check.entitlement === null ? {} : { maxBots: check.entitlement.botLimit },
      )
      options.workspaceStore.set(bot.id, requested)
      sendJson(res, 201, toBotView(bot, await options.runtime.listTasks(), workspaceDirFor(bot.id)))
      return
    }
    if (route.length === 2 && route[0] === 'bots' && method === 'GET') {
      const bot = await options.runtime.getBot(route[1] as string)
      if (bot === null || bot.deletedAt !== undefined) throw notFound('unknown_bot', 'That bot does not exist.')
      sendJson(res, 200, toBotView(bot, await options.runtime.listTasks({ botId: bot.id }), workspaceDirFor(bot.id)))
      return
    }
    if (route.length === 2 && route[0] === 'bots' && method === 'PATCH') {
      const botId = route[1] as string
      const body = await readJson(req)
      const permission = body.permissionLevel === undefined ? undefined : parsePermission(body.permissionLevel)
      if (body.permissionLevel !== undefined && permission === null) {
        throw badRequest('invalid_permission_level', 'That permission level is not recognised.')
      }
      const updated = await options.runtime.updateBot(botId, {
        ...(body.name === undefined ? {} : { name: String(body.name) }),
        ...(body.instructions === undefined
          ? {}
          : { instructions: body.instructions === null ? null : String(body.instructions) }),
        ...(permission === null || permission === undefined ? {} : { permissionLevel: permission }),
        ...(body.model === undefined ? {} : { model: parseModel(body.model) ?? effectiveModel() }),
      })
      if (body.workspaceDir !== undefined) {
        options.workspaceStore.set(botId, str(body.workspaceDir))
      }
      sendJson(res, 200, toBotView(updated, await options.runtime.listTasks({ botId }), workspaceDirFor(botId)))
      return
    }
    if (route.length === 2 && route[0] === 'bots' && method === 'DELETE') {
      const botId = route[1] as string
      const deleted = await options.runtime.deleteBot(botId)
      sendJson(res, 200, { deleted: true, botId: deleted.id })
      return
    }
    if (route.length === 3 && route[0] === 'bots' && route[2] === 'tasks' && method === 'GET') {
      const botId = route[1] as string
      sendJson(res, 200, (await options.runtime.listTasks({ botId })).map(toTaskSummary))
      return
    }
    if (route.length === 3 && route[0] === 'bots' && route[2] === 'thread' && method === 'GET') {
      const botId = route[1] as string
      const tasks = await options.runtime.listTasks({ botId })
      const out: Record<string, EventEnvelope[]> = {}
      for (const task of tasks) out[task.id] = (await options.runtime.history(task.id)).slice(-MAX_EVENT_HISTORY)
      sendJson(res, 200, out)
      return
    }

    // ----------------------------------------------------------------- tasks
    if (route.length === 1 && route[0] === 'tasks' && method === 'GET') {
      const botId = str(query.get('botId'))
      const state = parseState(query.get('state'))
      const tasks = await options.runtime.listTasks({
        ...(botId === null ? {} : { botId }),
        ...(state === null ? {} : { state }),
      })
      sendJson(res, 200, tasks.map(toTaskSummary))
      return
    }
    if (route.length === 1 && route[0] === 'tasks' && method === 'POST') {
      const body = await readJson(req)
      const botId = str(body.botId)
      const goal = str(body.goal)
      if (botId === null) throw badRequest('invalid_bot', 'A task needs a bot.')
      if (goal === null) throw badRequest('invalid_goal', 'A task needs a goal.')
      const bot = await options.runtime.getBot(botId)
      if (bot === null) throw notFound('unknown_bot', 'That bot does not exist.')
      await requireWritableBot(botId)
      const check = await options.entitlement.checkStartTask()
      if (!check.allowed) throw planBlocked(check.code ?? 'plan_blocked', check.reason ?? 'Your plan has ended.')
      const permissionLevel = body.permissionLevel === undefined ? null : parsePermission(body.permissionLevel)
      if (body.permissionLevel !== undefined && permissionLevel === null) {
        throw badRequest('invalid_permission_level', 'That permission level is not recognised.')
      }
      const workspaceDir = str(body.workspaceDir) ?? workspaceDirFor(bot.id)
      const todos = parseTodos(body.todos)
      // F4: a task that cannot reach a model never enters the queue. The user
      // sees "Set up a model" in the UI instead of a fatal run failure.
      const readiness = await checkModelReady(
        options.settings,
        options.secrets,
        parseModel(body.model) ?? bot.model,
      )
      if (!readiness.ready) throw conflict(readiness.code, readiness.message)
      const task = await options.runtime.createTask(
        {
          botId,
          goal,
          workspaceDir,
          permissionLevel: permissionLevel ?? bot.permissionLevel,
          model: readiness.model,
          ...(str(body.instructions) === null
            ? bot.instructions === undefined
              ? {}
              : { instructions: bot.instructions }
            : { instructions: str(body.instructions) as string }),
          ...(str(body.idempotencyKey) === null ? {} : { idempotencyKey: str(body.idempotencyKey) as string }),
        },
        todos === undefined ? {} : { todos },
      )
      options.hub.watch(task.id)
      sendJson(res, 201, await taskDetail(task.id))
      return
    }
    if (route.length === 2 && route[0] === 'tasks' && method === 'GET') {
      sendJson(res, 200, await taskDetail(route[1] as string))
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'GET' && route[2] === 'todos') {
      const taskId = route[1] as string
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      sendJson(res, 200, task.todos)
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'PUT' && route[2] === 'todos') {
      const body = await readJson(req)
      const todos = parseTodos(body.todos)
      if (todos === undefined) throw badRequest('invalid_todos', 'Provide a list of todos.')
      const task = await options.runtime.setTodos(route[1] as string, todos)
      sendJson(res, 200, toTaskSummary(task))
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'GET' && route[2] === 'events') {
      const taskId = route[1] as string
      const since = Number(query.get('since') ?? '0')
      sendJson(res, 200, await eventIds(options.runtime, taskId, Number.isFinite(since) ? since : 0))
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'POST' && route[2] === 'events') {
      const taskId = route[1] as string
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      const body = await readJson(req)
      const type = str(body.type)
      if (type === null) throw badRequest('invalid_event_type', 'An event needs a type.')
      await options.runtime.appendEvent(taskId, type, body.payload)
      sendJson(res, 201, { ok: true, taskId })
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'GET' && route[2] === 'approvals') {
      const taskId = route[1] as string
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      const durable = (await options.runtime.listApprovals(taskId)).map((approval) => ({
        id: approval.id,
        requestId: approval.requestId,
        toolCall: { name: approval.toolCall.name, input: redactor.redact(approval.toolCall.input) },
        reason: approval.reason,
        createdAt: approval.createdAt,
        ...(approval.outcome === undefined ? {} : { outcome: approval.outcome }),
        ...(approval.resolvedAt === undefined ? {} : { resolvedAt: approval.resolvedAt }),
      }))
      const gate = options.approvals.list({ taskId })
      const seen = new Set(gate.map((approval) => approval.requestId))
      sendJson(res, 200, [...gate, ...durable.filter((approval) => !seen.has(approval.requestId))])
      return
    }
    if (
      route.length === 4 &&
      route[0] === 'tasks' &&
      method === 'POST' &&
      route[2] === 'approvals'
    ) {
      const taskId = route[1] as string
      const requestId = route[3] as string
      const body = await readJson(req)
      const outcome = body.outcome
      if (outcome !== 'approved' && outcome !== 'rejected') {
        throw badRequest('invalid_outcome', 'An approval outcome must be approved or rejected.')
      }
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      const gateRecord = options.approvals.list({ taskId }).find((approval) => approval.requestId === requestId)
      if (gateRecord !== undefined) {
        if (gateRecord.outcome !== undefined) throw conflict('approval_already_resolved', 'That approval was already decided.')
        options.approvals.decide(taskId, requestId, outcome as ApprovalOutcome)
      } else {
        await options.runtime.approve(taskId, requestId, outcome as ApprovalOutcome)
      }
      sendJson(res, 200, { ok: true, taskId, requestId, outcome })
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'GET' && route[2] === 'checkpoints') {
      sendJson(res, 200, await checkpointService.list(route[1] as string))
      return
    }
    if (
      route.length === 5 &&
      route[0] === 'tasks' &&
      route[2] === 'checkpoints' &&
      route[4] === 'diff' &&
      method === 'GET'
    ) {
      sendJson(res, 200, await checkpointService.diff(route[1] as string, route[3] as string))
      return
    }
    if (
      route.length === 5 &&
      route[0] === 'tasks' &&
      route[2] === 'checkpoints' &&
      route[4] === 'revert' &&
      method === 'POST'
    ) {
      const body = await readJson(req)
      if (body.confirm !== true) {
        throw badRequest('confirmation_required', 'Reverting a checkpoint needs confirm: true.')
      }
      sendJson(res, 200, await checkpointService.revert(route[1] as string, route[3] as string))
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && route[2] === 'checkpoints' && method === 'POST') {
      const taskId = route[1] as string
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      const body = await readJson(req)
      const stepId = str(body.stepId)
      const label = str(body.label)
      sendJson(
        res,
        201,
        await options.runtime.checkpoint(taskId, {
          ...(stepId === null ? {} : { stepId }),
          ...(label === null ? {} : { label }),
          state: body.state ?? null,
        }),
      )
      return
    }
    if (route.length === 3 && route[0] === 'tasks' && method === 'POST') {
      const taskId = route[1] as string
      const action = route[2]
      const existing = await options.runtime.getTask(taskId)
      if (existing === null) throw notFound('unknown_task', 'That task does not exist.')
      if (action === 'start' || action === 'resume') {
        await requireWritableBot(existing.botId)
        const check = await options.entitlement.checkStartTask()
        if (!check.allowed) throw planBlocked(check.code ?? 'plan_blocked', check.reason ?? 'Your plan has ended.')
        sendJson(res, 200, toTaskSummary(await startTask(taskId)))
        return
      }
      if (action === 'pause') {
        sendJson(res, 200, toTaskSummary(await options.runtime.pause(taskId)))
        return
      }
      if (action === 'cancel') {
        options.approvals.rejectPending(taskId)
        sendJson(res, 200, toTaskSummary(await options.runtime.cancel(taskId)))
        return
      }
      if (action === 'revert') {
        const body = await readJson(req)
        const checkpointId = str(body.checkpointId)
        if (checkpointId === null) throw badRequest('invalid_checkpoint', 'A checkpoint id is required.')
        sendJson(res, 200, await options.runtime.revert(taskId, checkpointId as never))
        return
      }
      if (action === 'transition') {
        const body = await readJson(req)
        const to = parseState(body.to)
        if (to === null) throw badRequest('invalid_state', 'That task state is not recognised.')
        if (to === 'running') {
          const check = await options.entitlement.checkStartTask()
          if (!check.allowed) throw planBlocked(check.code ?? 'plan_blocked', check.reason ?? 'Your plan has ended.')
          sendJson(res, 200, toTaskSummary(await startTask(taskId)))
          return
        }
        sendJson(res, 200, toTaskSummary(await options.runtime.transition(taskId, to)))
        return
      }
      throw notFound('unknown_route', 'That task action does not exist.')
    }

    // ------------------------------------------------------------ diagnostics
    if (route.length === 1 && route[0] === 'diagnostics' && method === 'GET') {
      const bundle = await diagnostics()
      sendJson(res, 200, bundle.report)
      return
    }
    if (route.length === 2 && route[0] === 'diagnostics' && route[1] === 'export' && method === 'GET') {
      const bundle = await diagnostics()
      res.setHeader('content-disposition', 'attachment; filename="h1bot-diagnostics.json"')
      sendJson(res, 200, bundle)
      return
    }

    // --------------------------------------------------------------- sessions
    if (route.length === 1 && route[0] === 'active' && method === 'GET') {
      const botId = str(query.get('botId'))
      const tasks = (await options.runtime.listTasks(botId === null ? {} : { botId })).filter(
        (task) => task.state === 'running' || task.state === 'queued' || task.state === 'waiting_approval',
      )
      sendJson(res, 200, { tasks: tasks.map(toTaskSummary), bots: await listBotViews() })
      return
    }
    if (route.length === 1 && route[0] === 'sessions' && method === 'GET') {
      const botId = str(query.get('botId'))
      const tasks = await options.runtime.listTasks(botId === null ? {} : { botId })
      const grouped: Record<string, TaskSummary[]> = {}
      for (const task of tasks) {
        const bucket = grouped[task.botId] ?? []
        bucket.push(toTaskSummary(task))
        grouped[task.botId] = bucket
      }
      sendJson(res, 200, Object.fromEntries(Object.entries(grouped).map(([bot, list]) => [bot, list.toSorted((a, b) => b.createdAt - a.createdAt)])))
      return
    }

    // ----------------------------------------------------------- workspace tree
    if (route.length === 2 && route[0] === 'workspace' && route[1] === 'tree' && method === 'GET') {
      const botId = str(query.get('botId'))
      if (botId === null) throw badRequest('invalid_bot', 'A workspace tree needs a bot.')
      const bot = await options.runtime.getBot(botId)
      if (bot === null) throw notFound('unknown_bot', 'That bot does not exist.')
      const depthText = query.get('depth')
      const depth = depthText === null ? undefined : Number(depthText)
      const treePath = str(query.get('path'))
      sendJson(
        res,
        200,
        await readWorkspaceTree({
          root: workspaceDirFor(bot.id),
          ...(treePath === null ? {} : { path: treePath }),
          ...(depth === undefined || !Number.isFinite(depth) ? {} : { depth }),
        }),
      )
      return
    }
    if (route.length === 1 && route[0] === 'approvals' && method === 'GET') {
      const botId = str(query.get('botId'))
      const all = await options.runtime.listTasks(botId === null ? {} : { botId })
      const durable: ApprovalView[] = []
      for (const task of all) {
        for (const approval of await options.runtime.listApprovals(task.id)) {
          if (approval.outcome !== undefined) continue
          durable.push({
            id: approval.id,
            taskId: approval.taskId,
            requestId: approval.requestId,
            botId: task.botId,
            toolCall: { name: approval.toolCall.name, input: redactor.redact(approval.toolCall.input) },
            workspaceDir: task.workspaceDir,
            reason: approval.reason,
            createdAt: approval.createdAt,
            expiresAt: approval.createdAt,
            mandatory: true,
          })
        }
      }
      const gate = options.approvals.pending(botId === null ? {} : { botId })
      const seen = new Set(gate.map((approval) => approval.requestId))
      sendJson(res, 200, [...gate, ...durable.filter((approval) => !seen.has(approval.requestId))])
      return
    }

    // ---------------------------------------------------------------- secrets
    if (route.length === 1 && route[0] === 'secrets' && method === 'GET') {
      // The signing key lives in the same store but is the runtime's, not the
      // user's: listing it would invite a delete that rotates it silently.
      const names = (await options.secrets.list()).filter((name) => !isInternalSecretName(name))
      sendJson(res, 200, names)
      return
    }
    if (route.length === 1 && route[0] === 'secrets' && method === 'POST') {
      const body = await readJson(req)
      const key = str(body.key)
      const value = typeof body.value === 'string' ? body.value : null
      if (key === null || value === null) throw badRequest('invalid_secret', 'A secret needs a name and a value.')
      validateSecretKey(key)
      validateSecretValue(value)
      await options.secrets.set(key, value)
      // The value can appear in the very next event, approval or error, so the
      // server and the runtime must know it without a restart.
      redactor.registerSecret(key, value)
      options.runtime.rememberSecret(key, value)
      sendJson(res, 200, { saved: true, key })
      return
    }
    if (route.length === 2 && route[0] === 'secrets' && route[1] === 'delete' && method === 'POST') {
      const body = await readJson(req)
      const key = str(body.key)
      if (key === null) throw badRequest('invalid_secret', 'A secret name is required.')
      validateSecretKey(key)
      await options.secrets.delete(key)
      sendJson(res, 200, { deleted: true, key })
      return
    }

    // ----------------------------------------------------------- transcription
    if (
      route.length === 2 &&
      route[0] === 'transcription' &&
      route[1] === 'status' &&
      method === 'GET'
    ) {
      const service = options.transcription
      if (service === null || service === undefined) {
        throw notFound('unknown_route', 'That route does not exist.')
      }
      sendJson(res, 200, await service.status({ fresh: query.get('fresh') === '1' }))
      return
    }
    if (route.length === 1 && route[0] === 'transcription' && method === 'POST') {
      const service = options.transcription
      if (service === null || service === undefined) {
        throw notFound('unknown_route', 'That route does not exist.')
      }
      const body = await readJson(req)
      const mimeType = str(body.mimeType)
      if (mimeType === null) throw badRequest('invalid_audio', 'A recording needs its audio type.')
      const language = optionalStr(body.language)
      sendJson(
        res,
        200,
        await service.transcribe({
          bytes: decodeAudio(body.audio),
          mimeType,
          ...(language === undefined ? {} : { language }),
        }),
      )
      return
    }

    // ---------------------------------------------------------------- pairing
    if (route.length === 1 && route[0] === 'pairing' && method === 'GET') {
      const accountId = options.entitlement.accountId
      sendJson(res, 200, {
        paired: accountId !== null,
        accountId,
        // Whether the runtime holds a device credential to call the control
        // plane with. The URL itself always exists (build default or override).
        controlPlaneConfigured: options.entitlement.hasClient,
      })
      return
    }
    if (route.length === 1 && route[0] === 'pairing-code' && method === 'POST') {
      sendJson(res, 200, await options.pairing.createPairingCode())
      return
    }
    if (route.length === 2 && route[0] === 'pairing' && route[1] === 'status' && method === 'GET') {
      sendJson(res, 200, await options.pairing.status())
      return
    }
    if (route.length === 2 && route[0] === 'pairing' && route[1] === 'redeem' && method === 'POST') {
      const body = await readJson(req)
      const code = str(body.code)
      if (code === null) throw badRequest('invalid_pairing_code', 'Enter the pairing code from the website.')
      const deviceName = str(body.deviceName) ?? defaultDeviceName()
      const platform = parsePlatform(body.platform) ?? currentPlatform()
      const input: PairDeviceInput = { code, deviceName, platform }
      sendJson(res, 200, await options.pairing.redeem(input))
      return
    }
    if (route.length === 2 && route[0] === 'pairing' && route[1] === 'retry' && method === 'POST') {
      sendJson(res, 200, await options.pairing.retry())
      return
    }

    // ---------------------------------------------------------------- settings
    if (route.length === 1 && route[0] === 'settings' && method === 'GET') {
      sendJson(res, 200, await settingsView())
      return
    }
    if (route.length === 1 && route[0] === 'settings' && method === 'PATCH') {
      await options.settings.patch(await readJson(req))
      // The endpoint or key may have changed; the transcription probe is stale.
      options.transcription?.reset()
      // The patch answer carries `hasKey` too, so the dialog can update its
      // "a key is saved" state without a second round trip.
      sendJson(res, 200, await settingsView())
      return
    }
    if (route.length === 2 && route[0] === 'settings' && route[1] === 'test' && method === 'POST') {
      // A real check, not a form validation: one minimal request to the
      // endpoint with the stored key (F4).
      const body = await readJson(req)
      sendJson(
        res,
        200,
        await testModelConnection({
          settings: options.settings,
          secrets: options.secrets,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          endpoint: body.modelEndpoint,
          model: body.model,
        }),
      )
      return
    }

    // ---------------------------------------------------------------- browser
    if (route.length === 2 && route[0] === 'browser' && route[1] === 'session' && method === 'GET') {
      const botId = str(query.get('botId'))
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      sendJson(res, 200, await options.browser.status(botId))
      return
    }
    if (route.length === 2 && route[0] === 'browser' && route[1] === 'session' && method === 'POST') {
      const body = await readJson(req)
      const botId = str(body.botId)
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      const startUrl = str(body.url)
      const view = await options.browser.open(botId, {
        ...(startUrl === null ? {} : { url: startUrl }),
        ...(typeof body.headless === 'boolean' ? { headless: body.headless } : {}),
        ...(Array.isArray(body.allowedHosts)
          ? {
              allowedHosts: body.allowedHosts.filter(
                (host): host is string => typeof host === 'string' && host.trim() !== '',
              ),
            }
          : {}),
      })
      sendJson(res, 200, view)
      return
    }
    if (
      route.length === 3 &&
      route[0] === 'browser' &&
      route[1] === 'session' &&
      route[2] === 'close' &&
      method === 'POST'
    ) {
      const body = await readJson(req)
      const botId = str(body.botId)
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      await options.browser.close(botId)
      sendJson(res, 200, { closed: true, botId })
      return
    }
    if (route.length === 2 && route[0] === 'browser' && route[1] === 'act' && method === 'POST') {
      const body = await readJson(req)
      const botId = str(body.botId)
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      const action = parseBrowserAction(body.action)
      const actor = body.actor === 'user' ? 'user' : 'agent'
      sendJson(res, 200, await options.browser.act(botId, action, actor))
      return
    }
    if (route.length === 2 && route[0] === 'browser' && route[1] === 'screenshot' && method === 'GET') {
      const botId = str(query.get('botId'))
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      sendJson(res, 200, await options.browser.screenshot(botId))
      return
    }
    if (
      route.length === 3 &&
      route[0] === 'browser' &&
      route[1] === 'takeover' &&
      (route[2] === 'begin' || route[2] === 'end') &&
      method === 'POST'
    ) {
      const body = await readJson(req)
      const botId = str(body.botId)
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      const holder = parseTakeoverHolder(body.holder)
      if (route[2] === 'begin') {
        sendJson(res, 200, options.browser.beginTakeover(botId, holder))
      } else {
        options.browser.endTakeover(botId, holder)
        sendJson(res, 200, { ended: true, botId })
      }
      return
    }
    if (route.length === 2 && route[0] === 'browser' && route[1] === 'live' && method === 'GET') {
      const botId = str(query.get('botId'))
      if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
      browserLiveRoute(res, options.browser, botId)
      return
    }

    // ---------------------------------------------------------------- automation
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'mcp' && route[2] === 'servers' && method === 'GET') {
      sendJson(res, 200, await options.automation.listMcpServers(automationAccount()))
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'workflows' && method === 'GET') {
      sendJson(res, 200, await options.automation.listWorkflows(automationAccount()))
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'workflows' && method === 'POST') {
      const accountId = automationAccount()
      const body = await readJson(req)
      const name = str(body.name)
      if (name === null) throw badRequest('invalid_workflow', 'A workflow needs a name.')
      const runner = parseRunner(body.runner, effectiveModel())
      if (!Array.isArray(body.steps) || body.steps.length === 0) {
        throw badRequest('invalid_workflow', 'A workflow needs at least one step.')
      }
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
        throw badRequest('invalid_workflow', 'The enabled flag must be true or false.')
      }
      const input: Omit<WorkflowInput, 'accountId'> = {
        name,
        runner,
        steps: body.steps as unknown as WorkflowInput['steps'],
        enabled: body.enabled !== false,
        ...(str(body.id) === null ? {} : { id: str(body.id) as string }),
        ...(str(body.description) === null ? {} : { description: str(body.description) as string }),
        ...(str(body.agentId) === null ? {} : { agentId: str(body.agentId) as string }),
        ...(isObject(body.variables) ? { variables: body.variables } : {}),
        ...(typeof body.maxSteps === 'number' ? { maxSteps: body.maxSteps } : {}),
      }
      sendJson(res, 201, options.automation.registerWorkflow(accountId, input))
      return
    }
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'workflows' && method === 'DELETE') {
      const accountId = automationAccount()
      const workflowId = route[2] as string
      options.automation.removeWorkflow(accountId, workflowId)
      sendJson(res, 200, { deleted: true, workflowId })
      return
    }
    if (
      route.length === 4 &&
      route[0] === 'automation' &&
      route[1] === 'workflows' &&
      route[3] === 'run' &&
      method === 'POST'
    ) {
      const accountId = automationAccount()
      const body = await readJson(req)
      const run = await options.automation.runWorkflow(
        accountId,
        route[2] as string,
        isObject(body.input) ? body.input : {},
        str(body.idempotencyKey) ?? undefined,
      )
      sendJson(res, 200, run)
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'triggers' && method === 'GET') {
      sendJson(res, 200, await options.automation.listTriggers(automationAccount()))
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'triggers' && method === 'POST') {
      const accountId = automationAccount()
      const body = await readJson(req)
      const kind = str(body.kind)
      if (
        kind === null ||
        !['schedule', 'webhook', 'event', 'manual', 'external'].includes(kind)
      ) {
        throw badRequest('invalid_trigger', 'A trigger needs a known kind.')
      }
      const input = { ...body, kind, accountId } as unknown as TriggerDraft
      sendJson(res, 201, options.automation.registerTrigger(accountId, input))
      return
    }
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'triggers' && method === 'PATCH') {
      const accountId = automationAccount()
      const body = await readJson(req)
      if (typeof body.enabled !== 'boolean') {
        throw badRequest('invalid_trigger', 'Only the enabled flag can be changed.')
      }
      sendJson(
        res,
        200,
        options.automation.setTriggerEnabled(accountId, route[2] as string, body.enabled),
      )
      return
    }
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'triggers' && method === 'DELETE') {
      const accountId = automationAccount()
      const triggerId = route[2] as string
      options.automation.removeTrigger(accountId, triggerId)
      sendJson(res, 200, { deleted: true, triggerId })
      return
    }
    if (
      route.length === 4 &&
      route[0] === 'automation' &&
      route[1] === 'triggers' &&
      route[3] === 'fire' &&
      method === 'POST'
    ) {
      const accountId = automationAccount()
      const body = await readJson(req)
      const run = await options.automation.fireTrigger(
        accountId,
        route[2] as string,
        isObject(body.payload) ? body.payload : {},
        str(body.idempotencyKey) ?? undefined,
      )
      sendJson(res, 200, run)
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'templates' && method === 'GET') {
      automationAccount()
      const category = str(query.get('category'))
      sendJson(res, 200, options.automation.listTemplates(category ?? undefined))
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'templates' && method === 'POST') {
      const accountId = automationAccount()
      const body = await readJson(req)
      sendJson(res, 201, await options.automation.registerTemplate(accountId, body as unknown as TaskTemplate))
      return
    }
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'templates' && method === 'DELETE') {
      const accountId = automationAccount()
      const templateId = route[2] as string
      await options.automation.removeTemplate(accountId, templateId)
      sendJson(res, 200, { deleted: true, templateId })
      return
    }
    if (route.length === 2 && route[0] === 'automation' && route[1] === 'tick' && method === 'POST') {
      automationAccount()
      await options.automation.tick(now())
      sendJson(res, 200, { ok: true })
      return
    }
    if (
      route.length === 3 &&
      route[0] === 'automation' &&
      route[1] === 'webhooks' &&
      method === 'POST'
    ) {
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers[name] = value
        else if (Array.isArray(value) && value.length > 0) headers[name] = value.join(', ')
      }
      const body = await readBodyText(req)
      sendJson(res, 200, await options.automation.handleWebhook(route[2] as string, { body, headers }))
      return
    }

    // ---------------------------------------------------------------- harness
    if (options.harness !== undefined && route[0] === 'harness') {
      const harness = options.harness
      const bodyTaskId = (body: JsonObject): string => {
        const taskId = str(body.taskId)
        if (taskId === null) throw badRequest('invalid_task', 'A task id is required.')
        return taskId
      }
      const queryBotId = (): string => {
        const botId = str(query.get('botId'))
        if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
        return botId
      }

      if (route.length === 2 && route[1] === 'approvals' && method === 'GET') {
        const filter: { taskId?: string; botId?: string; status?: ApprovalStatus } = {}
        const taskId = str(query.get('taskId'))
        const botId = str(query.get('botId'))
        const status = query.get('status')
        if (taskId !== null) filter.taskId = taskId
        if (botId !== null) filter.botId = botId
        if (status !== null) {
          if (!APPROVAL_STATUSES.includes(status as ApprovalStatus)) {
            throw badRequest('invalid_status', 'That approval status is not recognised.')
          }
          filter.status = status as ApprovalStatus
        }
        sendJson(res, 200, await harness.approvals.list(filter))
        return
      }
      if (route.length === 3 && route[1] === 'approvals' && route[2] === 'pending' && method === 'GET') {
        const filter: { taskId?: string; botId?: string } = {}
        const taskId = str(query.get('taskId'))
        const botId = str(query.get('botId'))
        if (taskId !== null) filter.taskId = taskId
        if (botId !== null) filter.botId = botId
        sendJson(res, 200, await harness.approvals.pending(filter))
        return
      }
      if (route.length === 3 && route[1] === 'approvals' && method === 'GET') {
        const request = await harness.approvals.get(route[2] as string)
        if (request === null) throw notFound('unknown_approval', 'That approval request does not exist.')
        sendJson(res, 200, request)
        return
      }
      if (route.length === 4 && route[1] === 'approvals' && route[3] === 'decide' && method === 'POST') {
        const body = await readJson(req)
        const outcome = body.outcome
        if (outcome !== 'approved' && outcome !== 'rejected') {
          throw badRequest('invalid_outcome', 'An approval outcome must be approved or rejected.')
        }
        const decidedBy = str(body.decidedBy)
        const reason = str(body.reason)
        sendJson(
          res,
          200,
          await harness.approvals.decide({
            taskId: bodyTaskId(body),
            requestId: route[2] as string,
            outcome,
            ...(decidedBy === null ? {} : { decidedBy }),
            ...(reason === null ? {} : { reason }),
          }),
        )
        return
      }
      if (
        route.length === 4 &&
        route[1] === 'approvals' &&
        route[3] === 'decide-signed' &&
        method === 'POST'
      ) {
        const body = await readJson(req)
        if (!isObject(body.decision)) {
          throw badRequest('invalid_decision', 'A signed decision is required.')
        }
        const decidedBy = str(body.decidedBy)
        const reason = str(body.reason)
        sendJson(
          res,
          200,
          await harness.approvals.decideSigned({
            taskId: bodyTaskId(body),
            decision: body.decision,
            ...(decidedBy === null ? {} : { decidedBy }),
            ...(reason === null ? {} : { reason }),
          }),
        )
        return
      }
      if (route.length === 3 && route[1] === 'approvals' && route[2] === 'preflight' && method === 'POST') {
        const body = await readJson(req)
        if (!Array.isArray(body.plan)) {
          throw badRequest('invalid_plan', 'A pre-flight needs a plan.')
        }
        const extra = isObject(body.options) ? body.options : {}
        sendJson(
          res,
          200,
          await harness.approvals.preflightBundle(
            bodyTaskId(body),
            body.plan as readonly PolicyPlanStep[],
            extra,
          ),
        )
        return
      }
      if (route.length === 2 && route[1] === 'tick' && method === 'POST') {
        const body = await readJson(req)
        sendJson(res, 200, await harness.approvals.tick(typeof body.now === 'number' ? body.now : now()))
        return
      }
      if (route.length === 2 && route[1] === 'inbox' && method === 'GET') {
        sendJson(res, 200, await harness.inbox.list())
        return
      }
      if (
        route.length === 4 &&
        route[1] === 'inbox' &&
        route[3] === 'decide' &&
        method === 'POST'
      ) {
        const body = await readJson(req)
        const outcome = body.outcome
        if (outcome !== 'approved' && outcome !== 'rejected') {
          throw badRequest('invalid_outcome', 'An approval outcome must be approved or rejected.')
        }
        const decidedBy = str(body.decidedBy) ?? 'human'
        await harness.inbox.decide(route[2] as string, outcome, decidedBy)
        sendJson(res, 200, { ok: true, requestId: route[2] })
        return
      }
      if (route.length === 2 && route[1] === 'autonomy' && method === 'GET') {
        const botId = queryBotId()
        sendJson(res, 200, { botId, autonomy: harness.autonomy.get(botId) })
        return
      }
      if (route.length === 2 && route[1] === 'autonomy' && method === 'PUT') {
        const body = await readJson(req)
        const botId = str(body.botId)
        if (botId === null) throw badRequest('invalid_bot', 'A bot id is required.')
        const autonomy = body.autonomy
        if (!isAutonomyLevel(autonomy)) {
          throw badRequest('invalid_autonomy', 'That autonomy level is not recognised.')
        }
        sendJson(res, 200, { botId, autonomy: harness.autonomy.set(botId, autonomy) })
        return
      }
      if (route.length === 2 && route[1] === 'standing-approvals' && method === 'GET') {
        const botId = queryBotId()
        sendJson(res, 200, harness.standingApprovals.list(botId))
        return
      }
      if (
        route.length === 3 &&
        route[1] === 'standing-approvals' &&
        route[2] === 'revoke' &&
        method === 'POST'
      ) {
        const body = await readJson(req)
        const botId = str(body.botId)
        const approvalId = str(body.approvalId)
        if (botId === null || approvalId === null) {
          throw badRequest('invalid_standing_approval', 'A bot and an approval id are required.')
        }
        sendJson(res, 200, {
          botId,
          approvalId,
          revoked: harness.standingApprovals.revoke(botId, approvalId),
        })
        return
      }
      if (route.length === 2 && route[1] === 'budget' && method === 'GET') {
        const taskId = str(query.get('taskId'))
        if (taskId === null) throw badRequest('invalid_task', 'A task id is required.')
        const [usage, limits] = await Promise.all([
          harness.budget.usage(taskId),
          harness.budget.limits(taskId),
        ])
        sendJson(res, 200, { taskId, usage, limits })
        return
      }
      if (route.length === 3 && route[1] === 'take-over' && route[2] === 'begin' && method === 'POST') {
        const body = await readJson(req)
        const by = str(body.by)
        if (by === null) throw badRequest('invalid_operator', 'A person is required.')
        const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined
        sendJson(
          res,
          200,
          await harness.takeOver.begin({
            taskId: bodyTaskId(body),
            by,
            ...(ttlMs === undefined ? {} : { ttlMs }),
          }),
        )
        return
      }
      if (route.length === 3 && route[1] === 'take-over' && route[2] === 'end' && method === 'POST') {
        const body = await readJson(req)
        const by = str(body.by)
        if (by === null) throw badRequest('invalid_operator', 'A person is required.')
        const taskId = bodyTaskId(body)
        sendJson(res, 200, { taskId, released: await harness.takeOver.end({ taskId, by }) })
        return
      }
      if (route.length === 2 && route[1] === 'take-over' && method === 'GET') {
        const taskId = str(query.get('taskId'))
        if (taskId === null) throw badRequest('invalid_task', 'A task id is required.')
        sendJson(res, 200, harness.takeOver.current(taskId))
        return
      }
      if (route.length === 2 && route[1] === 'sandbox' && method === 'GET') {
        const botId = queryBotId()
        sendJson(res, 200, await harness.sandbox.info(botId))
        return
      }
      if (route.length === 2 && route[1] === 'why' && method === 'GET') {
        const taskId = str(query.get('taskId'))
        if (taskId === null) throw badRequest('invalid_task', 'A task id is required.')
        sendJson(res, 200, await harness.why.autoApproved(taskId))
        return
      }
      throw notFound('unknown_route', 'That harness route does not exist.')
    }

    // ------------------------------------------------------------------ memory
    if (
      await handleMemoryRoute({
        runtime: options.runtime,
        route,
        method,
        query,
        req,
        res,
        readJson,
      })
    ) {
      return
    }

    // ------------------------------------------------------------------ streams
    if (route.length === 3 && route[0] === 'tasks' && route[2] === 'stream' && method === 'GET') {
      const taskId = route[1] as string
      const task = await options.runtime.getTask(taskId)
      if (task === null) throw notFound('unknown_task', 'That task does not exist.')
      const since = Math.max(0, Number(query.get('since') ?? '0') || 0)
      options.hub.watch(taskId)
      eventRoute(
        res,
        await eventIds(options.runtime, taskId, since),
        (handler) => options.hub.subscribe({ taskId }, handler),
        () => undefined,
      )
      return
    }
    if (route.length === 2 && route[0] === 'events' && route[1] === 'stream' && method === 'GET') {
      const botId = str(query.get('botId'))
      const taskId = str(query.get('taskId'))
      const backlog: EventEnvelope[] = []
      if (taskId !== null) {
        options.hub.watch(taskId)
        backlog.push(...(await eventIds(options.runtime, taskId, 0)).slice(-MAX_EVENT_HISTORY))
      } else if (botId !== null) {
        for (const task of await options.runtime.listTasks({ botId })) {
          options.hub.watch(task.id)
          backlog.push(...(await options.runtime.history(task.id)).slice(-MAX_EVENT_HISTORY))
        }
        backlog.sort((left, right) => left.ts - right.ts)
      }
      eventRoute(
        res,
        backlog,
        (handler) =>
          options.hub.subscribe(
            {
              ...(botId === null ? {} : { botId }),
              ...(taskId === null ? {} : { taskId }),
            },
            handler,
          ),
        () => undefined,
      )
      return
    }
    if (route.length === 3 && route[0] === 'automation' && route[1] === 'events' && route[2] === 'stream' && method === 'GET') {
      automationAccount()
      automationEventRoute(res, options.automation.feed, (handler) =>
        options.automation.feed.subscribe(handler),
      )
      return
    }

    throw notFound('unknown_route', 'That route does not exist.')
  }

  // `runTask` is fire-and-forget from a route, so the response reflects the
  // durable row as it is now rather than blocking until the run ends.
  // `DurableRuntime` has no synchronous getter, so read the promise above.
  return (req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end()
        return
      }
      sendError(res, error, options.logger, redactor)
    })
  }

  async function diagnostics(): Promise<DiagnosticsExport> {
    return buildDiagnostics({
      runtime: options.runtime,
      entitlement: options.entitlement,
      guard: options.guard,
      lock: () => inspectLock(options.config.lockPath),
      recovery: options.recovery,
      server: {
        version: options.config.version,
        pid: process.pid,
        port: options.getPort(),
        host: options.config.host,
        startedAt: options.startedAt,
        dbPath: options.config.dbPath,
      },
      workspaceStore: options.workspaceStore,
      secretNames: async () =>
        (await options.secrets.list()).filter((name) => !isInternalSecretName(name)),
      redactor,
      now,
    })
  }
}
