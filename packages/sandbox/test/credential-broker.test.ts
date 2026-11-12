import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { CredentialScope } from '@h1bot/contracts'
import {
  CredentialBroker,
  CredentialError,
  InMemoryLeaseStore,
  MAX_LEASE_TTL_MS,
  SqliteLeaseStore,
} from '../src/index.js'
import { BunExecutor } from './helpers.js'

const SECRET = 'zx7-very-private-lease-value'
const SECRET_KEY = 'github.token'
const SCOPE: CredentialScope = {
  botId: 'bot-1',
  taskId: 'task-1',
  tool: 'github.push',
  purpose: 'push a commit',
}

const secrets = {
  async get(key: string): Promise<string | null> {
    if (key === SECRET_KEY) return SECRET
    if (key === 'broken.key') throw new Error(`store exploded while reading ${key}`)
    return null
  },
}

let clock: number
let store: InMemoryLeaseStore
let broker: CredentialBroker

beforeEach(() => {
  clock = 1_700_000_000_000
  store = new InMemoryLeaseStore()
  broker = new CredentialBroker({ store, secrets, now: () => clock })
})

async function refusalCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    if (error instanceof CredentialError) return error.credentialCode
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : 'unknown'
  }
  throw new Error('expected the call to reject')
}

async function refusalMessage(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('expected the call to reject')
}

describe('CredentialBroker leases', () => {
  test('redeems inside the TTL and refuses at expiry on the fake clock', async () => {
    const issued = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    expect(issued.lease.expiresAt - issued.lease.issuedAt).toBe(15 * 60_000)

    clock = issued.lease.expiresAt - 1
    expect(await broker.redeem(issued.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool)).toBe(
      SECRET,
    )

    clock = issued.lease.expiresAt
    expect(
      await refusalCode(() =>
        broker.redeem(issued.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool),
      ),
    ).toBe('lease_expired')
  })

  test('clamps a TTL above the one hour hard cap', async () => {
    const issued = await broker.issue({
      secretKey: SECRET_KEY,
      scope: SCOPE,
      ttlMs: 10 * 60 * 60_000,
    })
    expect(issued.lease.expiresAt - issued.lease.issuedAt).toBe(MAX_LEASE_TTL_MS)
    expect(MAX_LEASE_TTL_MS).toBe(60 * 60_000)

    const tiny = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE, ttlMs: 0 })
    expect(tiny.lease.expiresAt - tiny.lease.issuedAt).toBe(1)
  })

  test('refuses a wrong task, bot or tool and leaves the lease live', async () => {
    const issued = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    const id = issued.lease.leaseId

    expect(await refusalCode(() => broker.redeem(id, 'task-other', SCOPE.botId, SCOPE.tool))).toBe(
      'lease_scope_mismatch',
    )
    expect(await refusalCode(() => broker.redeem(id, SCOPE.taskId, 'bot-other', SCOPE.tool))).toBe(
      'lease_scope_mismatch',
    )
    expect(await refusalCode(() => broker.redeem(id, SCOPE.taskId, SCOPE.botId, 'shell.run'))).toBe(
      'lease_scope_mismatch',
    )

    expect(await broker.activeLeases({ taskId: SCOPE.taskId })).toHaveLength(1)
    expect(await broker.redeem(id, SCOPE.taskId, SCOPE.botId, SCOPE.tool)).toBe(SECRET)
  })

  test('revoke is idempotent and a revoked lease cannot redeem', async () => {
    const issued = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    await broker.revoke(issued.lease.leaseId)
    const first = await store.get(issued.lease.leaseId)
    expect(first?.revokedAt).toBe(clock)

    clock += 5_000
    await broker.revoke(issued.lease.leaseId)
    const second = await store.get(issued.lease.leaseId)
    expect(second?.revokedAt).toBe(first?.revokedAt)

    expect(
      await refusalCode(() =>
        broker.redeem(issued.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool),
      ),
    ).toBe('lease_revoked')
    // Unknown ids are silently ignored, keeping revoke idempotent.
    await broker.revoke('lease_missing')
  })

  test('revokeAll kills every lease of the task only', async () => {
    const first = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    const second = await broker.issue({
      secretKey: SECRET_KEY,
      scope: { ...SCOPE, tool: 'github.fetch' },
    })
    const other = await broker.issue({
      secretKey: SECRET_KEY,
      scope: { ...SCOPE, taskId: 'task-2' },
    })

    expect(await broker.revokeAll(SCOPE.taskId)).toBe(2)
    expect(await broker.revokeAll(SCOPE.taskId)).toBe(0)
    expect(await broker.activeLeases({ taskId: SCOPE.taskId })).toHaveLength(0)
    expect(await broker.activeLeases({ taskId: 'task-2' })).toHaveLength(1)

    expect(
      await refusalCode(() => broker.redeem(first.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool)),
    ).toBe('lease_revoked')
    expect(
      await refusalCode(() =>
        broker.redeem(second.lease.leaseId, SCOPE.taskId, SCOPE.botId, 'github.fetch'),
      ),
    ).toBe('lease_revoked')
    expect(
      await broker.redeem(other.lease.leaseId, 'task-2', SCOPE.botId, SCOPE.tool),
    ).toBe(SECRET)
  })

  test('the secret never appears in a lease record or an error message', async () => {
    const issued = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    const stored = await store.get(issued.lease.leaseId)

    expect(JSON.stringify(issued.lease)).not.toContain(SECRET)
    expect(JSON.stringify(issued.handle)).not.toContain(SECRET)
    expect(JSON.stringify(stored)).not.toContain(SECRET)
    expect(issued.handle).not.toContain(issued.lease.leaseId)

    const wrong = await refusalMessage(() =>
      broker.redeem(issued.lease.leaseId, 'task-other', SCOPE.botId, SCOPE.tool),
    )
    await broker.revoke(issued.lease.leaseId)
    const revoked = await refusalMessage(() =>
      broker.redeem(issued.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool),
    )
    const missing = await refusalMessage(() => broker.issue({ secretKey: 'absent.key', scope: SCOPE }))
    const broken = await refusalMessage(() => broker.issue({ secretKey: 'broken.key', scope: SCOPE }))

    for (const message of [wrong, revoked, missing, broken]) {
      expect(message).not.toContain(SECRET)
      expect(message.toLowerCase()).not.toContain('exploded')
    }
  })

  test('the opaque handle can stand in for the lease id', async () => {
    const issued = await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })
    expect(
      await broker.redeem(issued.handle, SCOPE.taskId, SCOPE.botId, SCOPE.tool),
    ).toBe(SECRET)
  })
})

describe('CredentialBroker scrubbing', () => {
  test('scrubs the live secret from tool output and nested model context', async () => {
    await broker.issue({ secretKey: SECRET_KEY, scope: SCOPE })

    expect(broker.scrub(`tool said: ${SECRET} in the log`)).toBe(
      'tool said: [redacted] in the log',
    )
    expect(broker.scrub(`Authorization: Bearer ${'a'.repeat(20)}`)).toContain('[redacted]')

    const context = {
      messages: [{ role: 'user', content: `please use ${SECRET}` }],
      toolOutput: { stdout: SECRET, exitCode: 0 },
      list: [SECRET, 'safe'],
    }
    const scrubbed = broker.scrubDeep(context) as typeof context

    expect(JSON.stringify(scrubbed)).not.toContain(SECRET)
    expect(scrubbed.messages[0]?.content).toBe('please use [redacted]')
    expect(scrubbed.toolOutput).toEqual({ stdout: '[redacted]', exitCode: 0 })
    expect(scrubbed.list).toEqual(['[redacted]', 'safe'])
    // Non-mutating: the original payload is untouched.
    expect(context.messages[0]?.content).toContain(SECRET)
  })
})

describe('SqliteLeaseStore', () => {
  test('persists metadata only and supports redemption from a fresh broker', async () => {
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE credential_leases (
        lease_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        secret_key TEXT NOT NULL,
        scope TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX credential_leases_task_idx ON credential_leases(task_id);
    `)
    const sqliteStore = new SqliteLeaseStore(new BunExecutor(db))
    const first = new CredentialBroker({ store: sqliteStore, secrets, now: () => clock })
    const issued = await first.issue({ secretKey: SECRET_KEY, scope: SCOPE })

    const row = await sqliteStore.get(issued.lease.leaseId)
    expect(row).toMatchObject({ secretKey: SECRET_KEY, scope: SCOPE })
    expect(JSON.stringify(row)).not.toContain(SECRET)

    const restarted = new CredentialBroker({ store: sqliteStore, secrets, now: () => clock })
    expect(
      await restarted.redeem(issued.lease.leaseId, SCOPE.taskId, SCOPE.botId, SCOPE.tool),
    ).toBe(SECRET)
    expect((await restarted.activeLeases({ botId: SCOPE.botId })).map((l) => l.leaseId)).toEqual([
      issued.lease.leaseId,
    ])
    db.close()
  })
})
