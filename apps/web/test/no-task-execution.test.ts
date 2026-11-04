import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CONTRACT_PATHS } from '../src/api/generated/operations'
import { ROUTES } from '../src/router'
import { NAV_ITEMS } from '../src/content/navigation'

/**
 * CHECKLIST W8: the website never executes a task, and it never touches a model
 * provider key. Those two rules are cheap to regress while editing pages, so they
 * are checked against the source itself rather than trusted to review.
 */

const SRC = join(import.meta.dir, '..', 'src')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })
}

const FILES = sourceFiles(SRC).map((path) => ({
  path,
  // Paths are reported relative to the package so failures are readable.
  name: relative(SRC, path).replaceAll('\\', '/'),
  text: readFileSync(path, 'utf8'),
}))

function offenders(pattern: RegExp, allowed: readonly string[] = []): string[] {
  const hits: string[] = []
  for (const file of FILES) {
    if (allowed.includes(file.name)) continue
    const lines = file.text.split('\n')
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push(`${file.name}:${index + 1}: ${line.trim()}`)
    })
  }
  return hits
}

describe('no task execution on the website (W8)', () => {
  test('the contract the site calls has no task, bot or run operation', () => {
    for (const path of CONTRACT_PATHS) {
      expect(path).not.toMatch(/task|bot|run|execute|agent|job/i)
    }
  })

  test('no route or navigation entry offers to run anything', () => {
    for (const route of ROUTES) {
      expect(route.name).not.toMatch(/task|bot|run|execute|agent/i)
      expect(route.path).not.toMatch(/task|bot|run|execute|agent/i)
    }
    for (const item of NAV_ITEMS) {
      expect(item.label).not.toMatch(/run|start bot|execute/i)
    }
  })

  test('network access lives only in the API client', () => {
    expect(offenders(/\bfetch\b/, ['api/client.ts'])).toEqual([])
    expect(offenders(/XMLHttpRequest/)).toEqual([])
    expect(offenders(/sendBeacon/)).toEqual([])
    expect(offenders(/new WebSocket/)).toEqual([])
    expect(offenders(/EventSource/)).toEqual([])
  })

  test('no page calls a task, bot or execution function', () => {
    expect(offenders(/\b(start|run|execute|resume|cancel|retry)(Task|Agent|Bot)\b/)).toEqual([])
    expect(offenders(/\b(create|delete|list)(Task|Bot)s?\s*\(/)).toEqual([])
  })

  test('nothing writes to the console', () => {
    expect(offenders(/console\.(log|debug|info|warn|error)/)).toEqual([])
  })

  test('the model key is never named in code', () => {
    expect(offenders(/\bapiKey\b|\bapi_key\b|\bmodelKey\b|\bproviderKey\b|\bsecret\b/i)).toEqual([])
  })

  test('session tokens stay in sessionStorage, never localStorage', () => {
    expect(offenders(/localStorage/, ['api/token.ts'])).toEqual([])
    expect(offenders(/sessionStorage/, ['api/token.ts'])).toEqual([])
    expect(offenders(/document\.cookie/)).toEqual([])
  })

  test('the scan actually reads the app source', () => {
    expect(FILES.length).toBeGreaterThan(30)
    expect(FILES.some((file) => file.name === 'App.tsx')).toBe(true)
    expect(FILES.some((file) => file.name === 'api/client.ts')).toBe(true)
  })
})
