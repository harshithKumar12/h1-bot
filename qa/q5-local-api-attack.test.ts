/**
 * Q5 — the local API only answers its own app, on loopback, with the launch
 * token in a header.
 *
 * Every case runs against the real server (real guard, real routes) over a real
 * socket with explicit headers, because `fetch` cannot set `Host` or send
 * duplicate headers. The table covers token handling, URL tokens, origins,
 * fetch metadata, DNS rebinding, wrong ports, preflights, cookies and body
 * rules; positive cases prove the desktop renderer and native client still work.
 */
import { describe, expect, test } from 'bun:test'
import { socketRequest, type RawResponse, type SocketRequestOptions } from './support/env.js'
import { startQaServer, type QaServer } from './support/server.js'

interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string }
}

type Attack = readonly [name: string, options: SocketRequestOptions, status: number, code: string]

function errorCode(body: string): string | null {
  try {
    return (JSON.parse(body) as ErrorBody).error.code
  } catch {
    return null
  }
}

function bearer(qa: QaServer): string {
  return `Bearer ${qa.token}`
}

/** Every request goes over a plain socket so duplicate/odd headers survive. */
function send(qa: QaServer, options: SocketRequestOptions = {}): Promise<RawResponse> {
  return socketRequest('127.0.0.1', qa.handle.port, { path: '/api/health', ...options })
}

describe('Q5 local API attacks', () => {
  test(
    'token, origin, browser and body attacks are refused without running the route',
    async () => {
      const qa = await startQaServer()
      const port = qa.handle.port
      const token = qa.token
      const auth = { authorization: bearer(qa) }
      const loopback = `http://127.0.0.1:${port}`
      const json = { 'content-type': 'application/json' }

      const attacks: readonly Attack[] = [
        // --- token handling
        ['no token', { headers: {} }, 401, 'invalid_launch_token'],
        ['bad token', { headers: { authorization: 'Bearer not-the-real-token-0000' } }, 401, 'invalid_launch_token'],
        ['token in the query string', { path: `/api/health?token=${token}`, headers: auth }, 401, 'invalid_launch_token'],
        // A duplicate header is joined (or the first value kept) by the HTTP
        // layer, so ambiguity can never turn into a second accepted token.
        ['a bad first token with a valid second token', { headers: { authorization: ['Bearer invalid-token-0000', bearer(qa)] } }, 401, 'invalid_launch_token'],
        ['duplicate custom token headers', { headers: { 'x-h1bot-token': [token, token] } }, 401, 'invalid_launch_token'],
        ['two different tokens', { headers: { authorization: bearer(qa), 'x-h1bot-token': 'different-token-123456' } }, 401, 'invalid_launch_token'],
        ['non-bearer scheme', { headers: { authorization: `Basic ${token}` } }, 401, 'invalid_launch_token'],

        // --- origins
        ['a web origin', { headers: { ...auth, origin: 'https://evil.example' } }, 403, 'invalid_origin'],
        ['duplicate origin headers', { headers: { ...auth, origin: [loopback, 'https://evil.example'] } }, 403, 'invalid_origin'],
        ['an opaque origin', { headers: { ...auth, origin: 'null' } }, 403, 'invalid_origin'],
        ['an origin without the port', { headers: { ...auth, origin: 'http://127.0.0.1' } }, 403, 'invalid_origin'],
        ['an origin on another port', { headers: { ...auth, origin: `http://127.0.0.1:${port + 1}` } }, 403, 'invalid_origin'],
        ['an origin with a path', { headers: { ...auth, origin: `${loopback}/api` } }, 403, 'invalid_origin'],
        ['an origin with credentials', { headers: { ...auth, origin: `http://user:pass@127.0.0.1:${port}` } }, 403, 'invalid_origin'],
        ['an invalid origin scheme', { headers: { ...auth, origin: 'data:text/html,hi' } }, 403, 'invalid_origin'],

        // --- browser fetch metadata
        ['fetch-site without an origin', { headers: { ...auth, 'sec-fetch-site': 'cross-site' } }, 403, 'invalid_origin'],
        ['a top-level navigation', { headers: { ...auth, 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, 403, 'invalid_origin'],
        ['cross-site with a loopback origin', { headers: { ...auth, origin: loopback, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } }, 403, 'invalid_fetch_metadata'],
        ['navigate mode', { headers: { ...auth, 'sec-fetch-mode': 'navigate' } }, 403, 'browser_navigation_denied'],
        ['a document destination', { headers: { ...auth, 'sec-fetch-dest': 'document' } }, 403, 'browser_navigation_denied'],
        ['a script destination', { headers: { ...auth, 'sec-fetch-dest': 'script' } }, 403, 'browser_navigation_denied'],
        ['an unknown fetch mode', { headers: { ...auth, 'sec-fetch-mode': 'websocket' } }, 403, 'invalid_fetch_metadata'],
        ['an unknown fetch site', { headers: { ...auth, origin: loopback, 'sec-fetch-site': 'same-origin-maybe' } }, 403, 'invalid_fetch_metadata'],

        // --- host header (DNS rebinding, wrong port, malformed)
        ['a rebinding host', { headers: { ...auth, host: `evil.example:${port}` } }, 403, 'invalid_host'],
        ['a host without the port', { headers: { ...auth, host: '127.0.0.1' } }, 403, 'invalid_host'],
        ['a host on another port', { headers: { ...auth, host: `127.0.0.1:${port + 1}` } }, 403, 'invalid_host'],
        ['a host with credentials', { headers: { ...auth, host: `user:pass@127.0.0.1:${port}` } }, 403, 'invalid_host'],
        ['a host with a path', { headers: { ...auth, host: `127.0.0.1:${port}/api` } }, 403, 'invalid_host'],

        // --- preflight and methods
        ['a CORS preflight', { method: 'OPTIONS', headers: { ...auth, origin: loopback, 'access-control-request-method': 'POST' } }, 405, 'method_not_allowed'],
        ['an unsupported method', { method: 'TRACE', headers: auth }, 405, 'method_not_allowed'],

        // --- bodies
        ['a chunked body', { method: 'POST', path: '/api/bots', headers: { ...auth, ...json, 'transfer-encoding': 'chunked' }, body: '2\r\n{}\r\n0\r\n\r\n' }, 411, 'missing_content_length'],
        ['a non-JSON body', { method: 'POST', path: '/api/bots', headers: { ...auth, 'content-type': 'text/plain', 'content-length': '2' }, body: '{}' }, 415, 'invalid_content_type'],
        ['a cookie on a write', { method: 'POST', path: '/api/bots', headers: { ...auth, ...json, 'content-length': '2', cookie: 'session=abc' }, body: '{}' }, 403, 'invalid_origin'],
        ['a compressed body', { method: 'POST', path: '/api/bots', headers: { ...auth, ...json, 'content-encoding': 'gzip', 'content-length': '2' }, body: '{}' }, 415, 'invalid_content_type'],
        ['an oversized body', { method: 'POST', path: '/api/bots', headers: { ...auth, ...json, 'content-length': '2000000' } }, 413, 'body_too_large'],
      ]

      try {
        for (const [name, options, status, code] of attacks) {
          const response = await send(qa, options)
          expect(response.status, name).toBe(status)
          expect(errorCode(response.body), name).toBe(code)
          expect(response.body, name).not.toContain(token)
        }

        // A denial still carries the security headers and never grants CORS.
        const denied = await send(qa)
        expect(denied.headers['x-frame-options']).toBe('DENY')
        expect(denied.headers['x-content-type-options']).toBe('nosniff')
        expect(denied.headers['referrer-policy']).toBe('no-referrer')
        expect(denied.headers['cache-control']).toContain('no-store')
        expect(String(denied.headers['content-security-policy'])).toContain("frame-ancestors 'none'")
        expect(denied.headers['access-control-allow-origin']).toBeUndefined()
        expect(denied.headers['set-cookie']).toBeUndefined()

        // No refused request leaks the token into the log.
        expect(qa.logs.join('\n')).not.toContain(token)
      } finally {
        await qa.close()
      }
    },
    90_000,
  )

  test('the desktop renderer and native clients still reach the API', async () => {
    const qa = await startQaServer()
    const port = qa.handle.port
    const auth = { authorization: bearer(qa) }
    try {
      const allowed: readonly (readonly [string, SocketRequestOptions])[] = [
        ['a bearer token', { headers: auth }],
        ['the custom token header', { headers: { 'x-h1bot-token': qa.token } }],
        ['both headers with the same value', { headers: { ...auth, 'x-h1bot-token': qa.token } }],
        ['a second authorization header (the first wins)', { headers: { authorization: [bearer(qa), 'Bearer other-token-abcdef'] } }],
        ['a same-origin renderer request', { headers: { ...auth, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } }],
        ['the packaged app scheme, cross-site', { headers: { ...auth, origin: 'h1bot://app', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } }],
        ['the Vite dev origin', { headers: { ...auth, origin: 'http://localhost:5273' } }],
        ['a localhost host header', { headers: { ...auth, host: `localhost:${port}` } }],
        ['the packaged file:// renderer', { headers: { ...auth, origin: 'file://' } }],
        ['a native API-shaped request', { headers: { ...auth, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } }],
      ]
      for (const [name, options] of allowed) {
        const response = await send(qa, options)
        expect(response.status, name).toBe(200)
        expect(JSON.parse(response.body), name).toMatchObject({ ok: true })
      }
    } finally {
      await qa.close()
    }
  }, 60_000)

  test('a locked-down install refuses the file:// renderer but keeps the app scheme', async () => {
    const qa = await startQaServer({ env: { H1BOT_ALLOW_FILE_ORIGIN: 'false' } })
    const auth = { authorization: bearer(qa) }
    try {
      const file = await send(qa, { headers: { ...auth, origin: 'file://' } })
      expect(file.status).toBe(403)
      expect(errorCode(file.body)).toBe('invalid_origin')

      const appScheme = await send(qa, { headers: { ...auth, origin: 'h1bot://app' } })
      expect(appScheme.status).toBe(200)
    } finally {
      await qa.close()
    }
  }, 60_000)
})
