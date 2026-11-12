import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { SandboxEgressPolicy } from '@h1bot/contracts'
import * as surface from '../src/index.js'
import {
  FileSandbox,
  HARNESS_PROXY_EGRESS,
  InMemorySandboxStore,
  SandboxError,
} from '../src/index.js'
import { makeTempDir, removeTempDir } from './helpers.js'

let root: string
let sandbox: FileSandbox

beforeEach(async () => {
  root = await makeTempDir()
  sandbox = new FileSandbox({ store: new InMemorySandboxStore(), now: () => 1_000 })
})

afterEach(async () => {
  await removeTempDir(root)
})

async function rejectionCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    if (error instanceof SandboxError) return error.sandboxCode
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : 'unknown'
  }
  throw new Error('expected the call to reject')
}

describe('sandbox egress policy', () => {
  test('defaults to the harness proxy with no hosts', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    expect(info.egress).toEqual({ mode: 'harness-proxy', allowedHosts: [] })
    expect((await sandbox.get(info.id))?.egress).toEqual(info.egress)
    expect(HARNESS_PROXY_EGRESS.mode).toBe('harness-proxy')
    expect(Object.isFrozen(HARNESS_PROXY_EGRESS.allowedHosts)).toBe(true)
  })

  test('records allowed hosts per sandbox', async () => {
    const alpha = await sandbox.create({
      botId: 'bot-alpha',
      rootDir: root,
      egress: { mode: 'harness-proxy', allowedHosts: [' API.Example.com ', 'api.example.com'] },
    })
    const beta = await sandbox.create({ botId: 'bot-beta', rootDir: root })

    expect(alpha.egress.mode).toBe('harness-proxy')
    expect(alpha.egress.allowedHosts).toEqual(['api.example.com'])
    expect(beta.egress.allowedHosts).toEqual([])
    expect((await sandbox.get(alpha.id))?.egress.allowedHosts).toEqual(['api.example.com'])
  })

  test('refuses any mode other than the harness proxy', async () => {
    const policy = { mode: 'raw-socket', allowedHosts: [] } as unknown as SandboxEgressPolicy
    expect(await rejectionCode(() => sandbox.create({ botId: 'bot-alpha', rootDir: root, egress: policy }))).toBe(
      'sandbox_egress_denied',
    )
  })

  test('refuses an allowed host that is not a host name', async () => {
    for (const host of ['api.example.com/path', 'user@example.com', 'two words']) {
      expect(
        await rejectionCode(() =>
          sandbox.create({
            botId: 'bot-alpha',
            rootDir: root,
            egress: { mode: 'harness-proxy', allowedHosts: [host] },
          }),
        ),
      ).toBe('sandbox_egress_denied')
    }
  })

  test('exports no raw socket or network module surface', () => {
    const names = Object.keys(surface)
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      expect(name.toLowerCase()).not.toMatch(/socket|tcp|udp|raw.?net|node:net/)
    }
    expect(surface).not.toHaveProperty('net')
    expect(surface).not.toHaveProperty('socket')
  })
})
