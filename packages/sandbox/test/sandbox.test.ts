import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import {
  FileSandbox,
  InMemorySandboxStore,
  SandboxError,
  SqliteSandboxStore,
} from '../src/index.js'
import { BunExecutor, makeDirLink, makeTempDir, removeTempDir } from './helpers.js'

let root: string
let store: InMemorySandboxStore
let sandbox: FileSandbox

beforeEach(async () => {
  root = await makeTempDir()
  store = new InMemorySandboxStore()
  sandbox = new FileSandbox({ store, now: () => 1_000 })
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

describe('FileSandbox lifecycle', () => {
  test('create is idempotent for the same bot', async () => {
    const first = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    const second = await sandbox.create({ botId: 'bot-alpha', rootDir: root })

    expect(second.id).toBe(first.id)
    expect(second.workspaceDir).toBe(first.workspaceDir)
    expect(second.state).toBe('ready')
    expect(second.egress).toEqual({ mode: 'harness-proxy', allowedHosts: [] })
    expect(await sandbox.list('bot-alpha')).toHaveLength(1)
    expect((await stat(first.workspaceDir)).isDirectory()).toBe(true)
  })

  test('two bots get separate folders', async () => {
    const alpha = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    const beta = await sandbox.create({ botId: 'bot-beta', rootDir: root })

    expect(alpha.id).not.toBe(beta.id)
    expect(alpha.workspaceDir).not.toBe(beta.workspaceDir)
    await writeFile(path.join(alpha.workspaceDir, 'a.txt'), 'alpha')
    expect(await pathExists(path.join(beta.workspaceDir, 'a.txt'))).toBe(false)
  })

  test('refuses a folder name with traversal or a separator', async () => {
    const names = ['../escape', '..\\escape', 'nested/child', 'nested\\child', '..']
    for (const name of names) {
      expect(await rejectionCode(() => sandbox.create({ botId: 'bot-alpha', rootDir: root, name }))).toBe(
        'sandbox_invalid_name',
      )
    }
    expect(await sandbox.list()).toHaveLength(0)
    expect(await pathExists(path.join(root, '..', 'escape'))).toBe(false)
  })

  test('unknown ids answer with a typed not-found error', async () => {
    expect(await sandbox.get('sbx_missing')).toBeNull()
    expect(await rejectionCode(() => sandbox.use('sbx_missing'))).toBe('sandbox_not_found')
    expect(await rejectionCode(() => sandbox.snapshot('sbx_missing'))).toBe('sandbox_not_found')
  })

  test('persist then use from a fresh instance sees the same files', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    await writeFile(path.join(info.workspaceDir, 'keep.txt'), 'persisted')
    await sandbox.persist(info.id)

    const restarted = new FileSandbox({ store, now: () => 2_000 })
    const reused = await restarted.use(info.id)

    expect(reused.id).toBe(info.id)
    expect(reused.workspaceDir).toBe(info.workspaceDir)
    expect(reused.state).toBe('ready')
    expect(await readFile(path.join(reused.workspaceDir, 'keep.txt'), 'utf8')).toBe('persisted')
  })

  test('destroy removes the folder but get still reports destroyed', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    await writeFile(path.join(info.workspaceDir, 'gone.txt'), 'x')

    await sandbox.destroy(info.id)

    expect(await pathExists(info.workspaceDir)).toBe(false)
    expect(await sandbox.get(info.id)).toMatchObject({ id: info.id, state: 'destroyed' })
    expect(await rejectionCode(() => sandbox.snapshot(info.id))).toBe('sandbox_destroyed')
    // Destroy is idempotent and keeps the record.
    await sandbox.destroy(info.id)
    expect(await sandbox.list('bot-alpha')).toHaveLength(1)
  })

  test('list filters by bot', async () => {
    await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    await sandbox.create({ botId: 'bot-beta', rootDir: root })

    expect(await sandbox.list()).toHaveLength(2)
    expect((await sandbox.list('bot-alpha')).map((info) => info.botId)).toEqual(['bot-alpha'])
  })
})

describe('FileSandbox snapshots', () => {
  test('counts files and bytes and copies the tree', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    await mkdir(path.join(info.workspaceDir, 'notes'), { recursive: true })
    await writeFile(path.join(info.workspaceDir, 'notes', 'a.md'), 'one')
    await writeFile(path.join(info.workspaceDir, 'notes', 'b.txt'), 'hello world')
    await writeFile(path.join(info.workspaceDir, 'root.txt'), 'x')

    const snapshot = await sandbox.snapshot(info.id, 'checkpoint')

    expect(snapshot.sandboxId).toBe(info.id)
    expect(snapshot.files).toBe(3)
    expect(snapshot.bytes).toBe(15)
    expect(await readFile(path.join(snapshot.dir, 'notes', 'a.md'), 'utf8')).toBe('one')
    expect(await readFile(path.join(snapshot.dir, 'notes', 'b.txt'), 'utf8')).toBe('hello world')
    expect(await readFile(path.join(snapshot.dir, 'root.txt'), 'utf8')).toBe('x')
    expect((await store.listSnapshots(info.id)).map((row) => row.label)).toEqual(['checkpoint'])
  })

  test('does not follow a link to a folder outside the sandbox', async () => {
    const outside = await makeTempDir('h1bot-outside-')
    try {
      const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
      await writeFile(path.join(info.workspaceDir, 'local.txt'), 'inside')
      await writeFile(path.join(outside, 'private.txt'), 'outside')
      const linked = await makeDirLink(outside, path.join(info.workspaceDir, 'linked'))
      if (!linked) return // This host refuses links; the traversal test still runs elsewhere.

      const snapshot = await sandbox.snapshot(info.id)

      expect(snapshot.files).toBe(1)
      expect(await readdir(snapshot.dir)).toEqual(['local.txt'])
      expect(await readFile(path.join(snapshot.dir, 'local.txt'), 'utf8')).toBe('inside')
    } finally {
      await removeTempDir(outside)
    }
  })

  test('a link loop does not hang the snapshot', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    await writeFile(path.join(info.workspaceDir, 'a.txt'), 'a')
    const looped = await makeDirLink(info.workspaceDir, path.join(info.workspaceDir, 'loop'))
    if (!looped) return

    const snapshot = await sandbox.snapshot(info.id)

    expect(snapshot.files).toBe(1)
    expect(await readdir(snapshot.dir)).toEqual(['a.txt'])
  })

  test('refuses a snapshot source that escapes the root', async () => {
    const info = await sandbox.create({ botId: 'bot-alpha', rootDir: root })
    const record = await store.getSandbox(info.id)
    expect(record).not.toBeNull()
    if (record === null) return
    const outside = path.join(root, '..', 'outside-workspace')
    await store.saveSandbox({ ...record, workspaceDir: outside })

    expect(await rejectionCode(() => sandbox.snapshot(info.id))).toBe('sandbox_snapshot_denied')
    expect(await pathExists(outside)).toBe(false)
  })
})

describe('SqliteSandboxStore', () => {
  test('round-trips sandbox records and snapshots through the frozen table', async () => {
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE sandbox_snapshots (
        id TEXT PRIMARY KEY,
        sandbox_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        label TEXT,
        dir TEXT NOT NULL,
        files INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX sandbox_snapshots_sandbox_idx ON sandbox_snapshots(sandbox_id);
    `)
    const sqliteStore = new SqliteSandboxStore(new BunExecutor(db))
    const info = await new FileSandbox({ store: sqliteStore, now: () => 500 }).create({
      botId: 'bot-alpha',
      rootDir: root,
      egress: { mode: 'harness-proxy', allowedHosts: ['api.example.com'] },
    })

    const reopened = new SqliteSandboxStore(new BunExecutor(db))
    const record = await reopened.getSandbox(info.id)
    expect(record).toMatchObject({
      id: info.id,
      botId: 'bot-alpha',
      rootDir: path.normalize(root),
      state: 'ready',
      egress: { mode: 'harness-proxy', allowedHosts: ['api.example.com'] },
    })

    await new FileSandbox({ store: reopened, now: () => 600 }).snapshot(info.id, 'first')
    const snapshots = await reopened.listSnapshots(info.id)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.label).toBe('first')
    expect((await reopened.listSandboxes('bot-alpha')).map((row) => row.id)).toEqual([info.id])
    db.close()
  })
})
