import { describe, expect, test } from 'bun:test'
import { SafetyError } from '../src/errors.js'
import {
  API_CONTENT_SECURITY_POLICY,
  guardResponseHeaders,
} from '../src/local-api/headers.js'
import {
  LocalApiGuard,
  assertLoopbackBind,
  createLocalApiGuard,
  isLoopbackHostname,
  redactRequestHeaders,
  type GuardRequest,
  type GuardResponse,
} from '../src/local-api/guard.js'
import { createLaunchToken, isWellFormedLaunchToken, timingSafeEqualString } from '../src/local-api/token.js'

const PORT = 45_999
const TOKEN = createLaunchToken()

function guard(options: Partial<ConstructorParameters<typeof LocalApiGuard>[0]> = {}) {
  return new LocalApiGuard({ token: TOKEN, port: PORT, ...options })
}

interface RequestInput {
  method?: string
  url?: string
  headers?: Record<string, string | string[] | undefined>
  remoteAddress?: string
}

function request(input: RequestInput = {}): GuardRequest {
  const headers: Record<string, string | string[] | undefined> = {
    host: `127.0.0.1:${PORT}`,
    authorization: `Bearer ${TOKEN}`,
    ...input.headers,
  }
  return {
    method: input.method ?? 'GET',
    url: input.url ?? '/api/health',
    headers,
    ...(input.remoteAddress ? { socket: { remoteAddress: input.remoteAddress } } : {}),
  }
}

function codeOf(input: GuardRequest, instance = guard()): string {
  const decision = instance.check(input)
  expect(decision.ok).toBe(false)
  return decision.code
}

describe('launch token', () => {
  test('creates well-formed random tokens', () => {
    const a = createLaunchToken()
    const b = createLaunchToken()
    expect(isWellFormedLaunchToken(a)).toBe(true)
    expect(a).not.toBe(b)
    expect(a.startsWith('h1b_')).toBe(true)
  })

  test('compares without leaking length', () => {
    expect(timingSafeEqualString('abcdef', 'abcdef')).toBe(true)
    expect(timingSafeEqualString('abcdef', 'abcdeg')).toBe(false)
    expect(timingSafeEqualString('a', 'a'.repeat(100))).toBe(false)
    expect(timingSafeEqualString(undefined, 'x')).toBe(false)
  })
})

describe('local API guard authentication', () => {
  test('accepts a Bearer token', () => {
    expect(guard().check(request()).ok).toBe(true)
  })

  test('accepts the x-h1bot-token header', () => {
    expect(guard().check(request({ headers: { authorization: undefined, 'x-h1bot-token': TOKEN } })).ok).toBe(
      true,
    )
  })

  test('refuses a missing token', () => {
    expect(codeOf(request({ headers: { authorization: undefined } }))).toBe('invalid_launch_token')
  })

  test('refuses a wrong or truncated token', () => {
    expect(codeOf(request({ headers: { authorization: `Bearer ${TOKEN}x` } }))).toBe('invalid_launch_token')
    expect(codeOf(request({ headers: { authorization: 'Bearer ' } }))).toBe('invalid_launch_token')
  })

  test('refuses the token in the URL', () => {
    for (const name of ['token', 'access_token', 'api_key', 'key', 'auth']) {
      expect(codeOf(request({ url: `/api/x?${name}=${TOKEN}` }))).toBe('invalid_launch_token')
    }
  })

  test('refuses two different tokens in one request', () => {
    expect(
      codeOf(request({ headers: { authorization: `Bearer ${TOKEN}`, 'x-h1bot-token': 'other-token-value' } })),
    ).toBe('invalid_launch_token')
  })

  test('refuses duplicate token headers', () => {
    expect(codeOf(request({ headers: { authorization: ['Bearer ' + TOKEN, 'Bearer ' + TOKEN] } }))).toBe(
      'invalid_launch_token',
    )
  })

  test('refuses a non-Bearer Authorization header', () => {
    expect(codeOf(request({ headers: { authorization: TOKEN } }))).toBe('invalid_launch_token')
    expect(codeOf(request({ headers: { authorization: `Basic ${TOKEN}` } }))).toBe('invalid_launch_token')
  })

  test('a custom token must be long enough', () => {
    expect(() => new LocalApiGuard({ token: 'short' })).toThrow(SafetyError)
    const custom = 'custom-token-123456'
    const instance = new LocalApiGuard({ token: custom, port: PORT })
    expect(instance.check(request({ headers: { authorization: `Bearer ${custom}` } })).ok).toBe(true)
  })
})

describe('local API guard host allow-list', () => {
  test('accepts loopback hosts with the listening port', () => {
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]) {
      expect(guard().check(request({ headers: { host } })).ok).toBe(true)
    }
  })

  test('refuses a remote host name even when it resolves to loopback', () => {
    for (const host of [`evil.example:${PORT}`, `127.0.0.1.nip.io:${PORT}`, `localhost.:${PORT}`]) {
      expect(codeOf(request({ headers: { host } }))).toBe('invalid_host')
    }
  })

  test('refuses the wrong port or a missing port', () => {
    expect(codeOf(request({ headers: { host: '127.0.0.1:5000' } }))).toBe('invalid_host')
    expect(codeOf(request({ headers: { host: '127.0.0.1' } }))).toBe('invalid_host')
  })

  test('refuses a missing, duplicated or malformed Host header', () => {
    expect(codeOf(request({ headers: { host: undefined } }))).toBe('invalid_host')
    expect(codeOf(request({ headers: { host: ['127.0.0.1:45999', '127.0.0.1:45999'] } }))).toBe('invalid_host')
    expect(codeOf(request({ headers: { host: `127.0.0.1:${PORT}/evil` } }))).toBe('invalid_host')
    expect(codeOf(request({ headers: { host: `user@127.0.0.1:${PORT}` } }))).toBe('invalid_host')
    expect(codeOf(request({ headers: { host: `127.0.0.1:${PORT} extra` } }))).toBe('invalid_host')
  })

  test('refuses non-loopback remote sockets', () => {
    expect(codeOf(request({ remoteAddress: '10.0.0.5' }))).toBe('invalid_host')
    expect(guard().check(request({ remoteAddress: '127.0.0.1' })).ok).toBe(true)
    expect(guard().check(request({ remoteAddress: '::ffff:127.0.0.1' })).ok).toBe(true)
    expect(guard().check(request({ remoteAddress: '::1' })).ok).toBe(true)
  })
})

describe('local API guard origin and fetch metadata', () => {
  test('accepts a same-origin browser request', () => {
    expect(
      guard().check(
        request({
          headers: {
            origin: `http://127.0.0.1:${PORT}`,
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'cors',
            'sec-fetch-dest': 'empty',
          },
        }),
      ).ok,
    ).toBe(true)
  })

  test('accepts a native request with no origin or fetch metadata', () => {
    expect(guard().check(request()).ok).toBe(true)
  })

  test('refuses an opaque or missing-in-browser origin', () => {
    expect(codeOf(request({ headers: { origin: 'null' } }))).toBe('invalid_origin')
    expect(codeOf(request({ headers: { origin: '', 'sec-fetch-site': 'same-origin' } }))).toBe('invalid_origin')
    expect(codeOf(request({ headers: { 'sec-fetch-site': 'same-origin' } }))).toBe('invalid_origin')
  })

  test('refuses a foreign web origin and suffix tricks', () => {
    for (const origin of [
      'https://evil.example',
      `http://127.0.0.1:${PORT}.evil.example`,
      `http://localhost.evil.example:${PORT}`,
      `http://127.0.0.1:${PORT + 1}`,
      `http://user:pass@127.0.0.1:${PORT}`,
      `http://127.0.0.1:${PORT}/path`,
      `chrome-extension://abcdef`,
    ]) {
      expect(codeOf(request({ headers: { origin } }))).toBe('invalid_origin')
    }
  })

  test('refuses a bare loopback origin without the port', () => {
    expect(codeOf(request({ headers: { origin: 'http://127.0.0.1' } }))).toBe('invalid_origin')
  })

  test('allows a declared app origin but not file:// by default', () => {
    const appGuard = guard({ allowedOrigins: ['h1bot://app'] })
    expect(appGuard.check(request({ headers: { origin: 'h1bot://app' } })).ok).toBe(true)
    expect(codeOf(request({ headers: { origin: 'file://' } }), appGuard)).toBe('invalid_origin')
    const fileGuard = guard({ allowFileOrigin: true })
    expect(fileGuard.check(request({ headers: { origin: 'file://' } })).ok).toBe(true)
  })

  test('refuses cross-site browser requests unless the app origin is trusted', () => {
    const appGuard = guard({ allowedOrigins: ['h1bot://app'] })
    expect(
      appGuard.check(
        request({ headers: { origin: 'h1bot://app', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' } }),
      ).ok,
    ).toBe(true)
    expect(
      codeOf(
        request({
          headers: {
            origin: `http://127.0.0.1:${PORT}`,
            'sec-fetch-site': 'cross-site',
            'sec-fetch-mode': 'cors',
          },
        }),
      ),
    ).toBe('invalid_fetch_metadata')
  })

  test('refuses browser navigations and subresources', () => {
    expect(
      codeOf(request({ headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })),
    ).toBe('browser_navigation_denied')
    for (const dest of ['document', 'iframe', 'image', 'script', 'style', 'worker']) {
      expect(codeOf(request({ headers: { 'sec-fetch-dest': dest } }))).toBe('browser_navigation_denied')
    }
    expect(codeOf(request({ headers: { 'sec-fetch-dest': 'other' } }))).toBe('invalid_fetch_metadata')
    expect(codeOf(request({ headers: { 'sec-fetch-mode': 'no-corsx' } }))).toBe('invalid_fetch_metadata')
    expect(
      codeOf(
        request({
          headers: { origin: `http://127.0.0.1:${PORT}`, 'sec-fetch-site': 'cross-origin' },
        }),
      ),
    ).toBe('invalid_fetch_metadata')
  })

  test('refuses duplicated fetch metadata', () => {
    expect(
      codeOf(request({ headers: { 'sec-fetch-mode': ['cors', 'navigate'] } })),
    ).toBe('invalid_fetch_metadata')
  })

  test('refuses CORS preflights', () => {
    expect(codeOf(request({ method: 'OPTIONS' }))).toBe('method_not_allowed')
    expect(codeOf(request({ method: 'POST', headers: { 'access-control-request-method': 'POST' } }))).toBe(
      'method_not_allowed',
    )
  })
})

describe('local API guard methods and bodies', () => {
  const jsonHeaders = { 'content-type': 'application/json', 'content-length': '17' }

  test('refuses unsupported methods', () => {
    for (const method of ['TRACE', 'CONNECT', 'PATCHY', 'get; drop']) {
      expect(codeOf(request({ method }))).toBe('method_not_allowed')
    }
  })

  test('accepts a JSON POST with a declared length', () => {
    expect(guard().check(request({ method: 'POST', headers: jsonHeaders })).ok).toBe(true)
  })

  test('refuses non-JSON body types', () => {
    for (const contentType of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/jsonx',
    ]) {
      expect(
        codeOf(request({ method: 'POST', headers: { 'content-type': contentType, 'content-length': '2' } })),
      ).toBe('invalid_content_type')
    }
  })

  test('refuses chunked, invalid and oversized bodies', () => {
    expect(
      codeOf(
        request({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        }),
      ),
    ).toBe('missing_content_length')
    expect(
      codeOf(request({ method: 'POST', headers: { 'content-type': 'application/json', 'content-length': 'x' } })),
    ).toBe('invalid_content_type')
    expect(
      codeOf(
        request({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024) },
        }),
      ),
    ).toBe('body_too_large')
  })

  test('refuses a body without a content type', () => {
    expect(codeOf(request({ method: 'POST', headers: { 'content-length': '3' } }))).toBe('invalid_content_type')
  })

  test('accepts a bodyless DELETE and a bodyless POST', () => {
    expect(guard().check(request({ method: 'DELETE' })).ok).toBe(true)
    expect(guard().check(request({ method: 'POST' })).ok).toBe(true)
  })

  test('refuses cookies on a body request', () => {
    expect(
      codeOf(request({ method: 'POST', headers: { ...jsonHeaders, cookie: 'session=abc' } })),
    ).toBe('invalid_origin')
  })

  test('refuses compressed bodies', () => {
    expect(
      codeOf(request({ method: 'POST', headers: { ...jsonHeaders, 'content-encoding': 'gzip' } })),
    ).toBe('invalid_content_type')
    expect(
      guard().check(request({ method: 'POST', headers: { ...jsonHeaders, 'content-encoding': 'identity' } })).ok,
    ).toBe(true)
  })
})

describe('local API guard middleware', () => {
  function fakeResponse() {
    const headers: Record<string, string> = {}
    let body = ''
    let ended = false
    const response: GuardResponse = {
      statusCode: 200,
      setHeader(name, value) {
        headers[name.toLowerCase()] = value
        return response
      },
      end(chunk) {
        if (chunk !== undefined) body = chunk
        ended = true
        return response
      },
    }
    return {
      response,
      headers,
      get body() {
        return body
      },
      get ended() {
        return ended
      },
    }
  }

  test('passes a valid request through after setting security headers', () => {
    const harness = fakeResponse()
    let called = false
    guard().middleware()(request(), harness.response, () => {
      called = true
    })
    expect(called).toBe(true)
    expect(harness.ended).toBe(false)
    expect(harness.headers['content-security-policy']).toBe(API_CONTENT_SECURITY_POLICY)
    expect(harness.headers['x-frame-options']).toBe('DENY')
    expect(harness.headers['x-content-type-options']).toBe('nosniff')
  })

  test('answers a refused request with a JSON error and no token echo', () => {
    const harness = fakeResponse()
    guard().middleware()(
      request({ headers: { authorization: 'Bearer wrong-token-value' } }),
      harness.response,
      () => {
        throw new Error('should not run')
      },
    )
    expect(harness.ended).toBe(true)
    expect(harness.response.statusCode).toBe(401)
    expect(harness.headers['content-type']).toContain('application/json')
    expect(harness.body).toContain('invalid_launch_token')
    expect(harness.body).not.toContain(TOKEN)
    expect(harness.body).not.toContain('wrong-token-value')
    expect(harness.headers['x-frame-options']).toBe('DENY')
  })

  test('authorizeUpgrade requires a token and an origin', () => {
    const upgradeGuard = guard()
    expect(upgradeGuard.authorizeUpgrade(request({ headers: { origin: `http://127.0.0.1:${PORT}` } })).ok).toBe(
      true,
    )
    expect(upgradeGuard.authorizeUpgrade(request()).code).toBe('invalid_origin')
    expect(
      upgradeGuard.authorizeUpgrade(request({ headers: { origin: 'http://127.0.0.1:45999' } })).ok,
    ).toBe(true)
  })

  test('diagnostics never include the token', () => {
    const guardInstance = guard()
    const serialized = JSON.stringify({ ...guardInstance.toJSON(), text: String(guardInstance) })
    expect(serialized).not.toContain(TOKEN)
    expect(serialized).toContain('45999')
  })

  test('a custom port is required and enforced', () => {
    const instance = new LocalApiGuard({ token: TOKEN, port: 8080 })
    expect(instance.check(request({ headers: { host: '127.0.0.1:8080' } })).ok).toBe(true)
    expect(instance.check(request({ headers: { host: `127.0.0.1:${PORT}` } })).code).toBe('invalid_host')
    const anyPort = new LocalApiGuard({ token: TOKEN, requirePort: false })
    expect(anyPort.check(request({ headers: { host: '127.0.0.1:1234' } })).ok).toBe(true)
  })
})

describe('loopback bind and header helpers', () => {
  test('only loopback bind addresses are accepted', () => {
    expect(assertLoopbackBind('127.0.0.1')).toBe('127.0.0.1')
    expect(assertLoopbackBind('::1')).toBe('::1')
    expect(assertLoopbackBind('localhost')).toBe('localhost')
    for (const host of ['0.0.0.0', '::', '192.168.1.5', '', 'example.com']) {
      expect(() => assertLoopbackBind(host)).toThrow(SafetyError)
    }
    expect(isLoopbackHostname('[::1]')).toBe(true)
    expect(isLoopbackHostname('127.1.2.3')).toBe(true)
    expect(isLoopbackHostname('128.0.0.1')).toBe(false)
  })

  test('refuses a non-loopback hostname in the allow-list config', () => {
    expect(() => guard({ allowedHostnames: ['evil.example'] })).toThrow(SafetyError)
  })

  test('response headers keep frame protection even if a route overrides CSP', () => {
    const headers = guardResponseHeaders({ contentSecurityPolicy: "default-src 'self'" })
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
    const restricted = guardResponseHeaders({ extra: { 'x-frame-options': 'ALLOWALL', 'x-custom': 'yes' } })
    expect(restricted['x-frame-options']).toBe('DENY')
    expect(restricted['x-custom']).toBe('yes')
  })

  test('request headers are redacted for logs', () => {
    const output = redactRequestHeaders({
      authorization: `Bearer ${TOKEN}`,
      'x-h1bot-token': TOKEN,
      cookie: 'a=b',
      host: '127.0.0.1:45999',
    })
    expect(output.authorization).toBe('[redacted]')
    expect(output['x-h1bot-token']).toBe('[redacted]')
    expect(output.cookie).toBe('[redacted]')
    expect(output.host).toBe('127.0.0.1:45999')
  })

  test('createLocalApiGuard is a thin factory', () => {
    expect(createLocalApiGuard({ token: TOKEN })).toBeInstanceOf(LocalApiGuard)
  })
})
