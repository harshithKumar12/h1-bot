import { badRequest } from './errors.js'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' } as const

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, 'cache-control': 'no-store', ...headers },
  })
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}

/** Reads a raw text body and enforces a hard size cap. */
export async function readTextBody(request: Request, limitBytes = 64 * 1024): Promise<string> {
  const raw = await request.text()
  if (raw.length > limitBytes) {
    throw badRequest('payload_too_large', 'Request body is too large.')
  }
  return raw
}

/** Reads a JSON request body and enforces a hard size cap. */
export async function readJsonBody(request: Request, limitBytes = 64 * 1024): Promise<unknown> {
  const raw = await readTextBody(request, limitBytes)
  if (raw.trim() === '') {
    throw badRequest('invalid_json', 'Request body must be JSON.')
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw badRequest('invalid_json', 'Request body must be JSON.')
  }
}
