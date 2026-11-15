import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { SECRET_KEYS } from '@h1bot/contracts'
import { InMemorySecretStore } from '@h1bot/safety'
import { createTestServer } from './helpers.js'

/**
 * A1 wiring, not relay logic (that has its own tests): the desktop only exposes
 * the approval-email routes when the feature flag is on, and with the flag off
 * the routes do not exist at all rather than returning an empty setting.
 */

const DEVICE_TOKEN = 'device-credential-1234567890abcdef'

function publicKey(): string {
  return generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('base64')
}

describe('approval email routes', () => {
  test('are absent when the relay flag is off', async () => {
    const server = await createTestServer()
    try {
      const response = await server.request('GET', '/api/approval-email')
      expect(response.status).toBe(404)
      const body = (await response.json()) as { error: { code: string } }
      expect(body.error.code).toBe('unknown_route')
      expect(server.handle.approvalRelay).toBeUndefined()
    } finally {
      await server.close()
    }
  })

  test('carry the address and the test send when the relay is enabled', async () => {
    const secrets = new InMemorySecretStore()
    await secrets.set(SECRET_KEYS.deviceToken, DEVICE_TOKEN)

    const calls: Array<{ method: string; path: string; auth: string | null }> = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const path = new URL(url).pathname
      const headers = new Headers(init?.headers)
      calls.push({ method: init?.method ?? 'GET', path, auth: headers.get('authorization') })
      if (path === '/approval-email' && init?.method === 'GET') {
        return Response.json({ address: 'owner@example.test', channel: 'email', updatedAt: 7 })
      }
      if (path === '/approval-email' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { address: string }
        return Response.json({ address: body.address, channel: 'email', updatedAt: 8 })
      }
      if (path === '/approval-email/test-send') {
        return Response.json({ sent: true, to: 'owner@example.test' })
      }
      // The immediate poll at boot: nothing queued.
      if (path === '/approval-decisions') return Response.json([])
      return Response.json({ code: 'unexpected' }, { status: 404 })
    }) as unknown as typeof fetch

    const server = await createTestServer({
      secrets,
      fetchImpl,
      env: {
        H1BOT_FEATURE_APPROVAL_LINK_RELAY: 'true',
        H1BOT_APPROVAL_RELAY_PUBLIC_KEY: publicKey(),
      },
    })
    try {
      expect(server.handle.approvalRelay).toBeDefined()

      const read = await server.request('GET', '/api/approval-email')
      expect(read.status).toBe(200)
      expect(await read.json()).toEqual({
        address: 'owner@example.test',
        channel: 'email',
        updatedAt: 7,
        ready: true,
      })

      const saved = await server.request('PUT', '/api/approval-email', { address: 'new@example.test' })
      expect(saved.status).toBe(200)
      expect(await saved.json()).toMatchObject({ address: 'new@example.test' })

      const sent = await server.request('POST', '/api/approval-email/test')
      expect(sent.status).toBe(200)
      expect(await sent.json()).toEqual({ sent: true, to: 'owner@example.test' })

      // The device credential travels in the header only, never in a URL.
      for (const call of calls) {
        if (call.path.startsWith('/approval')) {
          expect(call.auth).toBe(`Bearer ${DEVICE_TOKEN}`)
        }
      }
    } finally {
      await server.close()
    }
  })

  test('an unpaired computer is told to pair instead of seeing an empty address', async () => {
    const fetchImpl = (async () => Response.json([])) as unknown as typeof fetch
    const server = await createTestServer({
      fetchImpl,
      env: {
        H1BOT_FEATURE_APPROVAL_LINK_RELAY: 'true',
        H1BOT_APPROVAL_RELAY_PUBLIC_KEY: publicKey(),
      },
    })
    try {
      const response = await server.request('GET', '/api/approval-email')
      expect(response.status).toBe(409)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('approval_relay_unpaired')
    } finally {
      await server.close()
    }
  })
})
