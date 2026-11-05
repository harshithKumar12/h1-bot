import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { IPC } from '../src/shell/ipc'

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const CHANNEL_LITERAL = /'h1bot:[a-z:-]+'/g

describe('shell IPC contract', () => {
  const values = Object.values(IPC)
  const preload = read('../src/shell/preload.cjs')
  const main = read('../src/shell/main.mjs')

  it('registers every channel exactly once under the h1bot: prefix', () => {
    expect(new Set(values).size).toBe(values.length)
    for (const value of values) expect(value.startsWith('h1bot:')).toBe(true)
  })

  it('keeps preload.cjs in step with ipc.ts', () => {
    const used = new Set(preload.match(CHANNEL_LITERAL)?.map((match) => match.slice(1, -1)) ?? [])
    // oxlint-disable-next-line unicorn/no-array-sort -- sorts copies for comparison
    expect([...used].sort()).toEqual([...values].sort())
    for (const value of values) expect(preload).toContain(`'${value}'`)
  })

  it('keeps the main process on the same channel names', () => {
    const used = new Set(main.match(CHANNEL_LITERAL)?.map((match) => match.slice(1, -1)) ?? [])
    expect([...used]).toEqual([])
    for (const name of ['windowReveal', 'windowDismiss', 'windowConfirmClose', 'deepLink']) {
      expect(main).toContain(`IPC.${name}`)
    }
  })
})
