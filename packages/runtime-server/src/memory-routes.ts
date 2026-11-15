import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  MEMORY_KINDS,
  MEMORY_STATUSES,
  MemoryError,
  type DurableRuntime,
  type MemoryKind,
  type MemoryStatus,
  type MemoryUpdate,
} from '@h1bot/runtime'
import { badRequest, conflict, notFound } from './errors.js'

/**
 * User-facing memory routes (M1/FB8).
 *
 * The module is a no-op when the `memory` flag is off: `handleMemoryRoute`
 * returns `false`, so every `/api/memory*` request falls through to the same
 * `unknown_route` 404 the server returned before the feature existed. With the
 * flag on, a bot is still inert until the user opts it in.
 */

interface JsonObject {
  readonly [key: string]: unknown
}

export interface MemoryRouteDeps {
  readonly runtime: DurableRuntime
  readonly route: readonly string[]
  readonly method: string
  readonly query: URLSearchParams
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly readJson: (req: IncomingMessage) => Promise<JsonObject>
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', String(Buffer.byteLength(text, 'utf8')))
  res.end(text)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function queryBotId(query: URLSearchParams): string {
  const botId = str(query.get('botId'))
  if (botId === null) throw badRequest('invalid_bot', 'A memory request needs a bot id.')
  return botId
}

function bodyBotId(body: JsonObject): string {
  const botId = str(body.botId)
  if (botId === null) throw badRequest('invalid_bot', 'A memory request needs a bot id.')
  return botId
}

function parseKind(value: unknown): MemoryKind | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !(MEMORY_KINDS as readonly string[]).includes(value)) {
    throw badRequest('memory_invalid_kind', 'That memory kind is not recognised.')
  }
  return value as MemoryKind
}

function parseStatus(value: unknown): MemoryStatus {
  if (typeof value !== 'string' || !(MEMORY_STATUSES as readonly string[]).includes(value)) {
    throw badRequest('memory_invalid_status', 'That memory status is not recognised.')
  }
  return value as MemoryStatus
}

function parseTags(value: unknown): string[] {
  if (!Array.isArray(value)) throw badRequest('invalid_tags', 'Tags must be a list of strings.')
  return value.filter((tag): tag is string => typeof tag === 'string')
}

function httpError(error: unknown): Error {
  if (error instanceof MemoryError) {
    if (error.code === 'memory_not_found') return notFound(error.code, error.message)
    if (error.code === 'memory_duplicate_key') return conflict(error.code, error.message)
    return badRequest(error.code, error.message)
  }
  return error instanceof Error ? error : new Error(String(error))
}

function guard<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    throw httpError(error)
  }
}

async function asyncGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    throw httpError(error)
  }
}

export async function handleMemoryRoute(deps: MemoryRouteDeps): Promise<boolean> {
  const { runtime, route, method, query, req, res, readJson } = deps
  if (route[0] !== 'memory') return false
  const memory = runtime.memory
  // The flag off must be indistinguishable from the pre-feature server.
  if (!memory.isEnabled()) return false

  if (route.length === 1 && method === 'GET') {
    const botId = queryBotId(query)
    sendJson(res, 200, {
      enabled: true,
      botId,
      botEnabled: memory.isBotEnabled(botId),
      usage: memory.usage(botId),
      entries: memory.list(botId),
    })
    return true
  }

  if (route.length === 2 && route[1] === 'opt-in' && method === 'PUT') {
    const body = await readJson(req)
    const botId = bodyBotId(body)
    if (typeof body.enabled !== 'boolean') {
      throw badRequest('invalid_memory_opt_in', 'Provide enabled: true or false.')
    }
    guard(() => memory.setBotEnabled(botId, body.enabled as boolean))
    sendJson(res, 200, { botId, botEnabled: memory.isBotEnabled(botId) })
    return true
  }

  if (route.length === 1 && method === 'POST') {
    const body = await readJson(req)
    const botId = bodyBotId(body)
    const key = str(body.key)
    if (key === null) throw badRequest('memory_key_required', 'A memory entry needs a key.')
    const kind = parseKind(body.kind)
    const tags = body.tags === undefined ? undefined : parseTags(body.tags)
    const ttlMs = body.ttlMs === undefined ? undefined : Number(body.ttlMs)
    if (ttlMs !== undefined && !Number.isFinite(ttlMs)) {
      throw badRequest('memory_invalid_ttl', 'A memory lifetime must be a number of milliseconds.')
    }
    const entry = await asyncGuard(() =>
      memory.remember({
        scope: 'bot',
        scopeId: botId,
        key,
        value: body.value,
        ...(kind === undefined ? {} : { kind }),
        ...(tags === undefined ? {} : { tags }),
        ...(ttlMs === undefined ? {} : { ttlMs }),
      }),
    )
    sendJson(res, 201, entry)
    return true
  }

  if (route.length === 2 && route[1] === 'forget' && method === 'POST') {
    const body = await readJson(req)
    const botId = bodyBotId(body)
    const deleted = guard(() => memory.forgetBot(botId))
    sendJson(res, 200, { deleted, botId })
    return true
  }

  if (route.length === 2 && route[1] === 'export' && method === 'GET') {
    const botId = queryBotId(query)
    sendJson(res, 200, guard(() => memory.exportBot(botId)))
    return true
  }

  if (route.length === 2 && route[1] === 'search' && method === 'GET') {
    const botId = queryBotId(query)
    const text = str(query.get('q'))
    const kind = parseKind(query.get('kind'))
    const status = query.get('status')
    const limitText = query.get('limit')
    const limit = limitText === null ? undefined : Number(limitText)
    if (limit !== undefined && !Number.isFinite(limit)) {
      throw badRequest('invalid_limit', 'The search limit must be a number.')
    }
    sendJson(
      res,
      200,
      memory.search(botId, {
        ...(text === null ? {} : { text }),
        ...(kind === undefined ? {} : { kind }),
        ...(status === null
          ? {}
          : { statuses: [parseStatus(status)] }),
        ...(limit === undefined ? {} : { limit }),
      }),
    )
    return true
  }

  if (route.length === 2 && route[1] === 'workflows' && method === 'GET') {
    const botId = queryBotId(query)
    const status = query.get('status')
    sendJson(
      res,
      200,
      memory.listWorkflows(botId, status === null ? undefined : parseStatus(status)),
    )
    return true
  }

  if (
    route.length === 4 &&
    route[1] === 'workflows' &&
    (route[3] === 'confirm' || route[3] === 'dismiss') &&
    method === 'POST'
  ) {
    const botId = bodyBotId(await readJson(req))
    const id = route[2] as string
    const entry =
      route[3] === 'confirm'
        ? guard(() => memory.confirmWorkflow(botId, id))
        : guard(() => memory.dismissWorkflow(botId, id))
    sendJson(res, 200, entry)
    return true
  }

  if (route.length === 2 && method === 'PATCH') {
    const id = route[1] as string
    const body = await readJson(req)
    const patch: MemoryUpdate = {
      ...(body.key === undefined ? {} : { key: String(body.key) }),
      ...(body.value === undefined ? {} : { value: body.value }),
      ...(body.tags === undefined ? {} : { tags: parseTags(body.tags) }),
      ...(body.ttlMs === undefined
        ? {}
        : { ttlMs: body.ttlMs === null ? null : Number(body.ttlMs) }),
      ...(body.status === undefined ? {} : { status: parseStatus(body.status) }),
    }
    sendJson(res, 200, guard(() => memory.update(id, patch)))
    return true
  }

  if (route.length === 2 && method === 'DELETE') {
    const id = route[1] as string
    const deleted = await asyncGuard(() => memory.forget(id))
    if (!deleted) throw notFound('memory_not_found', 'That memory entry does not exist.')
    sendJson(res, 200, { deleted: true, id })
    return true
  }

  return false
}
