import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { request as httpRequest } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { createTestServer, type TestServer } from './helpers.js'

interface RawResponse {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly text: string
}

function raw(
  url: string,
  options: {
    method?: string
    path?: string
    headers?: Record<string, string>
    body?: string
  } = {},
): Promise<RawResponse> {
  return new Promise<RawResponse>((resolve, reject) => {
    const target = new URL(url)
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: Number(target.port),
        path: options.path ?? '/',
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function errorCode(response: RawResponse): unknown {
  try {
    return (JSON.parse(response.text) as { error?: { code?: unknown } }).error?.code
  } catch {
    return undefined
  }
}

let server: TestServer

beforeAll(async () => {
  server = await createTestServer()
})

afterAll(async () => {
  await server.close()
})

describe('local API guard (G4, P7-P13)', () => {
  test('rejects a request without the launch token', async () => {
    const response = await raw(server.url, { path: '/api/health' })
    expect(response.status).toBe(401)
    expect(errorCode(response)).toBe('invalid_launch_token')
    expect(response.headers['content-security-policy']).toContain("default-src 'none'")
    expect(response.headers['x-frame-options']).toBe('DENY')
    expect(response.headers['cache-control']).toContain('no-store')
  })

  test('rejects a wrong token and a token in the URL', async () => {
    const wrong = await raw(server.url, {
      path: '/api/health',
      headers: { authorization: 'Bearer not-the-launch-token' },
    })
    expect(wrong.status).toBe(401)
    expect(errorCode(wrong)).toBe('invalid_launch_token')

    const query = await raw(server.url, {
      path: `/api/health?token=${server.token}`,
      headers: { authorization: `Bearer ${server.token}` },
    })
    expect(query.status).toBe(401)
    expect(query.text).toContain('not in the URL')
  })

  test('accepts the token from x-h1bot-token', async () => {
    const response = await raw(server.url, {
      path: '/api/health',
      headers: { 'x-h1bot-token': server.token },
    })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.text).ok).toBe(true)
  })

  test('requires a loopback Host header naming the listening port', async () => {
    const port = new URL(server.url).port
    const foreign = await raw(server.url, {
      path: '/api/health',
      headers: { authorization: `Bearer ${server.token}`, host: `evil.example:${port}` },
    })
    expect(foreign.status).toBe(403)
    expect(errorCode(foreign)).toBe('invalid_host')

    const noPort = await raw(server.url, {
      path: '/api/health',
      headers: { authorization: `Bearer ${server.token}`, host: '127.0.0.1' },
    })
    expect(noPort.status).toBe(403)
    expect(errorCode(noPort)).toBe('invalid_host')

    const wrongPort = await raw(server.url, {
      path: '/api/health',
      headers: { authorization: `Bearer ${server.token}`, host: '127.0.0.1:1' },
    })
    expect(wrongPort.status).toBe(403)
    expect(errorCode(wrongPort)).toBe('invalid_host')
  })

  test('only accepts declared origins; file and app origins are configured explicitly', async () => {
    const headers = { authorization: `Bearer ${server.token}` }
    const denied = await raw(server.url, {
      path: '/api/health',
      headers: { ...headers, origin: 'http://evil.example:4444' },
    })
    expect(denied.status).toBe(403)
    expect(errorCode(denied)).toBe('invalid_origin')

    const opaque = await raw(server.url, {
      path: '/api/health',
      headers: { ...headers, origin: 'null' },
    })
    expect(opaque.status).toBe(403)

    const dev = await raw(server.url, {
      path: '/api/health',
      headers: { ...headers, origin: 'http://localhost:5273' },
    })
    expect(dev.status).toBe(200)

    const file = await raw(server.url, {
      path: '/api/health',
      headers: { ...headers, origin: 'file://' },
    })
    expect(file.status).toBe(200)
  })

  test('refuses CORS preflight and navigations', async () => {
    const options = await raw(server.url, {
      method: 'OPTIONS',
      path: '/api/health',
      headers: {
        authorization: `Bearer ${server.token}`,
        origin: 'http://localhost:5273',
        'access-control-request-method': 'POST',
      },
    })
    expect(options.status).toBe(405)
    expect(errorCode(options)).toBe('method_not_allowed')

    const navigate = await raw(server.url, {
      path: '/api/health',
      headers: { authorization: `Bearer ${server.token}`, 'sec-fetch-mode': 'navigate' },
    })
    expect(navigate.status).toBe(403)
    expect(errorCode(navigate)).toBe('browser_navigation_denied')
  })

  test('requires JSON bodies with a declared length and no cookies', async () => {
    const auth = { authorization: `Bearer ${server.token}` }
    const wrongType = await raw(server.url, {
      method: 'POST',
      path: '/api/bots',
      headers: { ...auth, 'content-type': 'text/plain', 'content-length': '2' },
      body: '{}',
    })
    expect(wrongType.status).toBe(415)
    expect(errorCode(wrongType)).toBe('invalid_content_type')

    const noType = await raw(server.url, {
      method: 'POST',
      path: '/api/bots',
      headers: { ...auth, 'content-length': '2' },
      body: '{}',
    })
    expect(noType.status).toBe(415)

    const chunked = await raw(server.url, {
      method: 'POST',
      path: '/api/bots',
      headers: { ...auth, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: '{}',
    })
    expect(chunked.status).toBe(411)
    expect(errorCode(chunked)).toBe('missing_content_length')

    const cookie = await raw(server.url, {
      method: 'POST',
      path: '/api/bots',
      headers: {
        ...auth,
        'content-type': 'application/json',
        'content-length': '2',
        cookie: 'session=abc',
      },
      body: '{}',
    })
    expect(cookie.status).toBe(403)
    expect(errorCode(cookie)).toBe('invalid_origin')
  })
})

describe('meta routes', () => {
  test('health reports the listening port and the instance lock, never the token', async () => {
    const body = await server.json<{
      ok: boolean
      port: number
      host: string
      lock: { locked: boolean }
    }>('GET', '/api/health')
    expect(body.ok).toBe(true)
    expect(body.port).toBe(Number(new URL(server.url).port))
    expect(body.host).toBe('127.0.0.1')
    expect(body.lock.locked).toBe(true)
    expect(JSON.stringify(body)).not.toContain(server.token)
  })

  test('config and links come from one configured origin', async () => {
    const config = await server.json<{
      accountId: string
      links: Record<string, string>
      server: { port: number }
    }>('GET', '/api/config')
    expect(config.accountId).toBe('acct_test')
    expect(config.links.website).toBe('https://h1bot.app')
    expect(config.links.pricing).toBe('https://h1bot.app/pricing')
    expect(config.links.download).toBe('https://h1bot.app/download')
    expect(config.links.account).toBe('https://h1bot.app/account')
    expect(config.links.computers).toBe('https://h1bot.app/account/computers')
    expect(config.links.pairing).toBe('https://h1bot.app/device')

    const links = await server.json<Record<string, string>>('GET', '/api/links')
    expect(links).toEqual(config.links)
  })

  test('bootstrap returns account, plan, links, empty collections and recovery', async () => {
    const body = await server.json<{
      account: { email: string; name: string; computers: number }
      entitlement: { plan: string }
      plan: { online: boolean }
      connectivity: { online: boolean }
      links: { website: string }
      bots: unknown[]
      tasks: unknown[]
      events: Record<string, unknown>
      approvals: unknown[]
      recovery: { reclaimed: string[]; resumable: string[]; waitingApproval: string[] }
    }>('GET', '/api/bootstrap')
    expect(body.account.email).toBe('ada@example.com')
    expect(body.account.computers).toBe(2)
    expect(body.entitlement.plan).toBe('monthly')
    expect(typeof body.connectivity.online).toBe('boolean')
    expect(body.links.website).toBe('https://h1bot.app')
    expect(body.bots).toEqual([])
    expect(body.tasks).toEqual([])
    expect(body.events).toEqual({})
    expect(body.approvals).toEqual([])
    expect(body.recovery).toEqual({ reclaimed: [], resumable: [], waitingApproval: [] })
  })

  test('entitlement and account routes describe the cached plan', async () => {
    const plan = await server.json<{ entitlement: { plan: string }; accountId: string }>(
      'GET',
      '/api/entitlement',
    )
    expect(plan.entitlement.plan).toBe('monthly')
    expect(plan.accountId).toBe('acct_test')

    const account = await server.json<{ email: string; initials: string }>('GET', '/api/account')
    expect(account.email).toBe('ada@example.com')
    expect(account.initials).toBe('AR')
  })

  test('unknown routes and malformed JSON fail with stable codes', async () => {
    const unknown = await server.request('GET', '/api/nope')
    expect(unknown.status).toBe(404)
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe('unknown_route')

    const outside = await server.request('GET', '/health')
    expect(outside.status).toBe(404)

    const malformed = await raw(server.url, {
      method: 'POST',
      path: '/api/bots',
      headers: {
        authorization: `Bearer ${server.token}`,
        'content-type': 'application/json',
        'content-length': '1',
      },
      body: '{',
    })
    expect(malformed.status).toBe(400)
    expect(errorCode(malformed)).toBe('invalid_json')
  })
})
