import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BrowserProfileStore } from '../../src/browser/profile.js'

const roots: string[] = []

function makeStore(): { readonly store: BrowserProfileStore; readonly root: string } {
  const root = mkdtempSync(join(tmpdir(), 'h1bot-browser-profile-'))
  roots.push(root)
  return { store: new BrowserProfileStore(root), root }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('BrowserProfileStore', () => {
  test('gives every bot its own directory under the root', () => {
    const { store, root } = makeStore()
    const first = store.ensure('bot_one')
    const second = store.ensure('bot_two')
    expect(first).not.toBe(second)
    expect(first.startsWith(root)).toBe(true)
    expect(existsSync(first)).toBe(true)
    expect(existsSync(second)).toBe(true)
    expect(statSync(first).isDirectory()).toBe(true)
  })

  test('is stable across calls for the same bot', () => {
    const { store } = makeStore()
    expect(store.ensure('bot_one')).toBe(store.ensure('bot_one'))
  })

  test('cannot be walked out of its root', () => {
    const { store, root } = makeStore()
    for (const hostile of ['../escape', '..\\escape', '/etc/passwd', 'C:\\Windows\\Temp', './', 'a/../../b']) {
      const path = store.pathFor(hostile)
      expect(path.startsWith(root)).toBe(true)
      expect(dirname(path)).toBe(root)
    }
    expect(() => store.pathFor('..')).toThrow()
    expect(() => store.pathFor('.')).toThrow()
    expect(() => store.pathFor('')).toThrow()
  })

  test('removes only one bot profile', () => {
    const { store } = makeStore()
    const first = store.ensure('bot_one')
    const second = store.ensure('bot_two')
    store.remove('bot_one')
    expect(existsSync(first)).toBe(false)
    expect(existsSync(second)).toBe(true)
  })
})
