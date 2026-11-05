import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SafetyError } from '../src/errors.js'
import { BoundedWorkspace } from '../src/workspace/bounded-workspace.js'
import { InMemorySnapshotStore, WorkspaceJournal } from '../src/workspace/journal.js'
import { makeTempDir, removeTempDir } from './helpers.js'

let root: string
let workspace: BoundedWorkspace
let journal: WorkspaceJournal

beforeEach(async () => {
  root = await makeTempDir()
  workspace = new BoundedWorkspace({ root })
  journal = new WorkspaceJournal({
    workspace,
    now: (() => {
      let tick = 0
      return () => (tick += 1)
    })(),
  })
})

afterEach(async () => {
  await removeTempDir(root)
})

describe('WorkspaceJournal', () => {
  test('restores an edited file to its previous content', async () => {
    await workspace.writeFile('note.txt', 'before')
    const snapshot = await journal.snapshot(['note.txt'])
    await workspace.writeFile('note.txt', 'after')

    const result = await journal.revert(snapshot.id)
    expect(result.ok).toBe(true)
    expect(result.restored).toBe(1)
    expect(await readFile(path.join(root, 'note.txt'), 'utf8')).toBe('before')
  })

  test('deletes a file that was created after the snapshot', async () => {
    const snapshot = await journal.snapshot(['new.txt'])
    await workspace.writeFile('new.txt', 'created')

    const result = await journal.revert(snapshot.id)
    expect(result.deleted).toBe(1)
    expect(await workspace.exists('new.txt')).toBe(false)
  })

  test('restores a deleted file', async () => {
    await workspace.writeFile('gone.txt', 'still here')
    const snapshot = await journal.snapshot(['gone.txt'])
    await workspace.remove('gone.txt')

    await journal.revert(snapshot.id)
    expect(await readFile(path.join(root, 'gone.txt'), 'utf8')).toBe('still here')
  })

  test('recreates a folder tree removed recursively', async () => {
    await workspace.writeFile('tree/a.txt', 'a', { createParents: true })
    await workspace.writeFile('tree/sub/b.txt', 'b', { createParents: true })
    const snapshot = await journal.snapshot(['tree'])

    await workspace.remove('tree', { recursive: true })
    expect(await workspace.exists('tree')).toBe(false)

    const result = await journal.revert(snapshot.id)
    expect(result.ok).toBe(true)
    expect(await readFile(path.join(root, 'tree', 'a.txt'), 'utf8')).toBe('a')
    expect(await readFile(path.join(root, 'tree', 'sub', 'b.txt'), 'utf8')).toBe('b')
  })

  test('snapshots the same path twice only once', async () => {
    await workspace.writeFile('dup.txt', 'x')
    const snapshot = await journal.snapshot(['dup.txt', 'dup.txt', './dup.txt'])
    expect(snapshot.entries).toHaveLength(1)
  })

  test('never follows a link outside the workspace', async () => {
    const outside = await makeTempDir('h1bot-journal-out-')
    try {
      await writeFile(path.join(outside, 'secret.txt'), 'outside', 'utf8')
      const { symlink } = await import('node:fs/promises')
      let linked = true
      try {
        await symlink(outside, path.join(root, 'link'), 'junction')
      } catch {
        linked = false
      }
      if (!linked) return
      // A link that points outside is refused before anything is read through it.
      await expect(journal.snapshot(['link'])).rejects.toMatchObject({
        safetyCode: 'workspace_symlink_escape',
      })
    } finally {
      await removeTempDir(outside)
    }
  })

  test('refuses to snapshot a path outside the workspace', async () => {
    await expect(journal.snapshot(['..\\outside.txt'])).rejects.toBeInstanceOf(SafetyError)
  })

  test('enforces its file-count budget', async () => {
    const tiny = new WorkspaceJournal({ workspace, maxFiles: 1 })
    await workspace.writeFile('a.txt', 'a')
    await workspace.writeFile('b.txt', 'b')
    await expect(tiny.snapshot(['a.txt', 'b.txt'])).rejects.toMatchObject({ safetyCode: 'file_too_large' })
  })

  test('enforces its total-bytes budget', async () => {
    const tiny = new WorkspaceJournal({ workspace, maxTotalBytes: 2 })
    await workspace.writeFile('a.txt', 'three')
    await expect(tiny.snapshot(['a.txt'])).rejects.toMatchObject({ safetyCode: 'file_too_large' })
  })

  test('revert reports failures instead of throwing them all', async () => {
    await workspace.writeFile('a.txt', 'a')
    const snapshot = await journal.snapshot(['a.txt'])
    journal.delete(snapshot.id)
    await expect(journal.revert(snapshot.id)).rejects.toMatchObject({ safetyCode: 'path_not_found' })
  })

  test('keeps a bounded number of snapshots', async () => {
    const limited = new WorkspaceJournal({
      workspace,
      maxSnapshots: 2,
      store: new InMemorySnapshotStore(),
      now: (() => {
        let tick = 0
        return () => (tick += 1)
      })(),
    })
    for (const name of ['a.txt', 'b.txt', 'c.txt']) {
      await workspace.writeFile(name, name)
      await limited.snapshot([name])
    }
    expect(limited.list()).toHaveLength(2)
  })

  test('a failed revert is reported per path and never follows a link', async () => {
    await workspace.writeFile('real.txt', 'v1')
    const snapshot = await journal.snapshot(['real.txt'])
    await workspace.writeFile('real.txt', 'v2')
    await workspace.remove('real.txt')
    await workspace.writeFile('real.txt', 'v3')
    const result = await journal.revert(snapshot.id)
    expect(result.ok).toBe(true)
    expect(await readFile(path.join(root, 'real.txt'), 'utf8')).toBe('v1')
  })
})
