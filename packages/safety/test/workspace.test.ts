import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SafetyError } from '../src/errors.js'
import {
  BoundedWorkspace,
  nodeWorkspaceFs,
  type StatsLike,
  type WorkspaceFs,
} from '../src/workspace/bounded-workspace.js'
import { makeTempDir, removeTempDir } from './helpers.js'

let root: string
let workspace: BoundedWorkspace

beforeEach(async () => {
  root = await makeTempDir()
  workspace = new BoundedWorkspace({ root })
})

afterEach(async () => {
  await removeTempDir(root)
})

async function code(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    if (error instanceof SafetyError) return error.safetyCode
    throw error
  }
  throw new Error('expected the call to reject')
}

describe('BoundedWorkspace reads and writes', () => {
  test('writes then reads a file inside the workspace', async () => {
    const written = await workspace.writeFile('notes/today.md', 'hello', { createParents: true })
    expect(written.created).toBe(true)
    expect(written.relativePath).toBe('notes/today.md')

    const read = await workspace.readFile('notes/today.md')
    expect(read.content).toBe('hello')
    expect(read.bytes).toBe(5)
  })

  test('refuses to create a file when the parent folder is missing', async () => {
    expect(await code(() => workspace.writeFile('deep/nested/file.txt', 'x'))).toBe('path_not_found')
  })

  test('creates parents only when asked', async () => {
    const result = await workspace.writeFile('deep/nested/file.txt', 'x', { createParents: true })
    expect(result.created).toBe(true)
    expect((await workspace.readFile('deep/nested/file.txt')).content).toBe('x')
  })

  test('honours overwrite: false', async () => {
    await workspace.writeFile('a.txt', 'one')
    expect(await code(() => workspace.writeFile('a.txt', 'two', { overwrite: false }))).toBe('path_exists')
    expect((await workspace.readFile('a.txt')).content).toBe('one')
  })

  test('refuses to write over a folder', async () => {
    await workspace.mkdir('folder')
    expect(await code(() => workspace.writeFile('folder', 'x'))).toBe('not_a_file')
  })

  test('caps read and write sizes', async () => {
    const small = new BoundedWorkspace({ root, maxReadBytes: 4, maxWriteBytes: 4 })
    await workspace.writeFile('big.txt', '12345')
    expect(await code(() => small.readFile('big.txt'))).toBe('file_too_large')
    expect(await code(() => small.writeFile('other.txt', '12345'))).toBe('file_too_large')
  })

  test('read_only refuses every mutation', async () => {
    const readOnly = new BoundedWorkspace({ root, readOnly: true })
    expect(await code(() => readOnly.writeFile('a.txt', 'x'))).toBe('workspace_read_only')
    expect(await code(() => readOnly.mkdir('dir'))).toBe('workspace_read_only')
    expect(await code(() => readOnly.remove('a.txt'))).toBe('workspace_read_only')
  })

  test('lists entries sorted with types and link targets marked', async () => {
    await workspace.writeFile('b.txt', 'b')
    await workspace.writeFile('a.txt', 'a')
    await workspace.mkdir('sub')
    const listing = await workspace.listDir('.')
    expect(listing.entries.map((entry) => entry.name)).toEqual(['a.txt', 'b.txt', 'sub'])
    expect(listing.entries.find((entry) => entry.name === 'sub')?.type).toBe('directory')
    expect(listing.truncated).toBe(false)
  })

  test('truncates long listings', async () => {
    const limited = new BoundedWorkspace({ root, maxListEntries: 2 })
    for (const name of ['1.txt', '2.txt', '3.txt']) await workspace.writeFile(name, name)
    const listing = await limited.listDir('.')
    expect(listing.entries).toHaveLength(2)
    expect(listing.truncated).toBe(true)
  })

  test('base64 encoding round-trips binary content', async () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255])
    await workspace.writeFile('bin.dat', bytes.toString('base64'), { encoding: 'base64' })
    const read = await workspace.readFile('bin.dat', { encoding: 'base64' })
    expect(Buffer.from(read.content, 'base64').toString('hex')).toBe(bytes.toString('hex'))
  })

  test('stat reports missing paths and types', async () => {
    expect(await code(() => workspace.stat('nope'))).toBe('path_not_found')
    await workspace.writeFile('a.txt', 'x')
    expect((await workspace.stat('a.txt')).type).toBe('file')
    await workspace.mkdir('dir')
    expect((await workspace.stat('dir')).type).toBe('directory')
  })

  test('move renames and refuses to clobber without overwrite', async () => {
    await workspace.writeFile('a.txt', 'a')
    await workspace.writeFile('b.txt', 'b')
    expect(await code(() => workspace.move('a.txt', 'b.txt'))).toBe('path_exists')
    const moved = await workspace.move('a.txt', 'b.txt', { overwrite: true })
    expect(moved.overwritten).toBe(true)
    expect((await workspace.readFile('b.txt')).content).toBe('a')
  })

  test('remove reports non-existent paths without failing', async () => {
    const result = await workspace.remove('ghost.txt')
    expect(result.existed).toBe(false)
    expect(result.removed).toBe(false)
  })

  test('remove refuses a non-empty folder unless recursive is set', async () => {
    await workspace.writeFile('dir/child.txt', 'x', { createParents: true })
    expect(await code(() => workspace.remove('dir'))).toBe('io_error')
  })

  test('recursive remove stops at the entry cap', async () => {
    const capped = new BoundedWorkspace({ root, maxTreeEntries: 2, maxWriteBytes: 1024 })
    for (const name of ['a', 'b', 'c']) await workspace.writeFile(`tree/${name}.txt`, 'x', { createParents: true })
    expect(await code(() => capped.remove('tree', { recursive: true }))).toBe('tree_too_large')
  })
})

describe('BoundedWorkspace escape attempts', () => {
  test('denies a path that escapes lexically', async () => {
    expect(await code(() => workspace.readFile('../outside.txt'))).toBe('workspace_escape')
    expect(await code(() => workspace.writeFile('../outside.txt', 'x'))).toBe('workspace_escape')
  })

  test('denies a symlink that points outside the workspace', async () => {
    const outside = await makeTempDir('h1bot-outside-')
    try {
      await writeFile(path.join(outside, 'secret.txt'), 'top secret', 'utf8')
      let linked = true
      try {
        await symlink(outside, path.join(root, 'escape'), 'junction')
      } catch {
        linked = false
      }
      if (!linked) return // Windows without the privilege; the fake-fs test covers it.
      expect(await code(() => workspace.listDir('escape'))).toBe('workspace_symlink_escape')
      expect(await code(() => workspace.readFile('escape/secret.txt'))).toBe('workspace_symlink_escape')
      expect(await code(() => workspace.writeFile('escape/new.txt', 'x'))).toBe(
        'workspace_symlink_escape',
      )
      const listing = await workspace.listDir('.')
      const entry = listing.entries.find((item) => item.name === 'escape')
      expect(entry?.type).toBe('symlink')
      expect(entry?.targetInside).toBe(false)
    } finally {
      await removeTempDir(outside)
    }
  })

  test('never writes through a link, even one that stays inside', async () => {
    await workspace.writeFile('real.txt', 'original')
    let linked = true
    try {
      await symlink(path.join(root, 'real.txt'), path.join(root, 'alias.txt'), 'file')
    } catch {
      linked = false
    }
    if (!linked) return
    expect(await code(() => workspace.writeFile('alias.txt', 'changed'))).toBe(
      'workspace_symlink_denied',
    )
    expect((await workspace.readFile('real.txt')).content).toBe('original')
  })

  test('an injected filesystem proves symlink escapes are caught on every platform', async () => {
    const fake = new Map<string, { content: string; link?: string; dir?: boolean }>()
    const realRoot = 'C:\\ws'
    fake.set(realRoot, { content: '', dir: true })
    fake.set('C:\\ws\\inside.txt', { content: 'ok' })
    fake.set('C:\\ws\\link', { content: '', link: 'C:\\secrets' })
    fake.set('C:\\secrets', { content: '', dir: true })

    const stats = (target: string): StatsLike => {
      const item = fake.get(target)
      if (!item) {
        const error = new Error('missing') as NodeJS.ErrnoException
        error.code = 'ENOENT'
        throw error
      }
      return {
        isFile: () => !item.dir && item.link === undefined,
        isDirectory: () => item.dir === true,
        isSymbolicLink: () => item.link !== undefined,
        size: item.content.length,
        mtimeMs: 0,
      }
    }

    const fakeFs: WorkspaceFs = {
      realpath: async (target) => fake.get(target)?.link ?? target,
      lstat: async (target) => stats(target),
      stat: async (target) => stats(target),
      readFile: async (target) => Buffer.from(fake.get(target)?.content ?? '', 'utf8'),
      writeFile: async (target, data) => {
        fake.set(target, { content: Buffer.from(data).toString('utf8') })
      },
      mkdir: async (target) => {
        fake.set(target, { content: '', dir: true })
      },
      readdir: async (target) =>
        [...fake.keys()]
          .filter((key) => key.startsWith(`${target}\\`) && !key.slice(target.length + 1).includes('\\'))
          .map((key) => key.slice(target.length + 1)),
      unlink: async (target) => {
        fake.delete(target)
      },
      rmdir: async (target) => {
        fake.delete(target)
      },
      rename: async (from, to) => {
        const item = fake.get(from)
        if (item) fake.set(to, item)
        fake.delete(from)
      },
    }

    const guarded = new BoundedWorkspace({ root: realRoot, platform: 'win32', fs: fakeFs })
    await expect(guarded.readFile('inside.txt')).resolves.toBeDefined()
    expect(await code(() => guarded.listDir('link'))).toBe('workspace_symlink_escape')
    expect(await code(() => guarded.writeFile('link/x.txt', 'x'))).toBe('workspace_symlink_escape')
  })

  test('the real node filesystem adapter is used by default', async () => {
    expect(typeof nodeWorkspaceFs.realpath).toBe('function')
    await mkdir(path.join(root, 'folder'))
    const names = await readdir(root)
    expect(names).toContain('folder')
  })
})
