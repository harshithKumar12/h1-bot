import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UI_CONTENT_SECURITY_POLICY } from '@h1bot/safety'
import { createTestServer, type TestServer } from './helpers.js'

/**
 * The desktop UI is served by the local API so the window and the API share an
 * origin (the guard refuses cross-origin calls and CORS preflights). These tests
 * cover that route and confirm the API itself is still token-gated.
 */

interface RawResponse {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly text: string
}

function raw(url: string, path: string, method = 'GET'): Promise<RawResponse> {
  return new Promise<RawResponse>((resolve, reject) => {
    const target = new URL(url)
    const req = httpRequest(
      { hostname: target.hostname, port: Number(target.port), path, method },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

let server: TestServer
let root: string
let outside: string

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'h1bot-ui-'))
  outside = mkdtempSync(join(tmpdir(), 'h1bot-ui-outside-'))
  writeFileSync(join(root, 'index.html'), '<!doctype html><div id="root"></div>')
  writeFileSync(join(outside, 'secret.txt'), 'not for the browser')
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'assets', 'index-abc123.js'), 'console.log("ui")')
  server = await createTestServer({ rendererDir: root })
})

afterAll(async () => {
  await server.close()
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('desktop UI served by the local server', () => {
  test('serves index.html on / without a launch token', async () => {
    const response = await raw(server.url, '/')
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(response.headers['content-security-policy']).toBe(UI_CONTENT_SECURITY_POLICY)
    expect(response.text).toContain('id="root"')
  })

  test('serves hashed assets with the script content type', async () => {
    const response = await raw(server.url, '/assets/index-abc123.js')
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(response.text).toBe('console.log("ui")')
  })

  test('falls back to the SPA shell for a client-side route', async () => {
    const response = await raw(server.url, '/workspace/some-bot')
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8')
  })

  test('does not hand HTML back for a missing asset', async () => {
    const response = await raw(server.url, '/assets/missing.js')
    expect(response.status).toBe(404)
  })

  test('refuses a path that escapes the renderer directory', async () => {
    const response = await raw(server.url, '/%2e%2e%2fsecret.txt')
    expect(response.status).toBe(404)
    expect(response.text).not.toContain('not for the browser')
  })

  test('keeps the API token-gated even when the UI is served', async () => {
    const response = await raw(server.url, '/api/health')
    expect(response.status).toBe(401)
  })
})
