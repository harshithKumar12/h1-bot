import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, test } from 'bun:test'
import {
  AGENCY_CATALOG,
  findNexusItems,
  parseExample,
  parseRoleAgent,
  type RoleAgent,
} from '../src/index.js'
import { buildCatalog, renderCatalogModule } from '../scripts/build-catalog.js'
import type { VendorManifest } from '../scripts/vendor.js'

/**
 * The vendored snapshot is the source of truth. These tests read it from disk
 * exactly as the build script does, so the generated catalog cannot drift and a
 * hand edit to `src/generated/catalog.ts` fails here.
 */

const ROOT = join(import.meta.dir, '..')
const VENDOR = join(ROOT, 'vendor', 'agency-agents')
const GENERATED = join(ROOT, 'src', 'generated', 'catalog.ts')

function manifest(): VendorManifest {
  return JSON.parse(readFileSync(join(VENDOR, 'MANIFEST.json'), 'utf8')) as VendorManifest
}

function stem(path: string): string {
  return (path.split('/').pop() ?? path).replace(/\.md$/, '')
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function walk(directory: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

describe('vendored snapshot', () => {
  test('is pinned, MIT licensed and covers only engineering and examples', () => {
    const pinned = manifest()
    expect(pinned.repository).toBe('https://github.com/msitarzewski/agency-agents')
    expect(pinned.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(pinned.license).toBe('MIT')
    expect(pinned.scope).toEqual(['engineering/**/*.md', 'examples/**/*.md'])
    expect(pinned.files.length).toBeGreaterThan(0)
    expect(pinned.files.every((file) => /^(engineering|examples)\//.test(file.path))).toBe(true)
    expect(readFileSync(join(VENDOR, 'LICENSE'), 'utf8')).toContain('MIT License')
  })

  test('every recorded file exists with the recorded hash and size', () => {
    for (const file of manifest().files) {
      const path = join(VENDOR, file.path)
      expect(Bun.file(path).size).toBe(file.bytes)
      expect(sha256(path)).toBe(file.sha256)
    }
  })

  test('contains no nexus item, and the exclusion is recorded instead', () => {
    const pinned = manifest()
    expect(findNexusItems(AGENCY_CATALOG)).toEqual([])
    expect(pinned.excluded.some((path) => /nexus/i.test(path))).toBe(true)
    for (const path of walk(VENDOR)) {
      const relativePath = relative(VENDOR, path).split(sep).join('/')
      expect(relativePath).not.toMatch(/nexus/i)
    }
  })
})

describe('catalog parsing', () => {
  test('every vendored markdown file parses', () => {
    const pinned = manifest()
    const roles: RoleAgent[] = []
    for (const file of pinned.files) {
      const raw = readFileSync(join(VENDOR, file.path), 'utf8')
      if (file.path.startsWith('engineering/')) {
        const role = parseRoleAgent(raw, file.path, stem(file.path))
        expect(role.name.length).toBeGreaterThan(0)
        expect(role.description.length).toBeGreaterThan(0)
        expect(role.prompt.trim().length).toBeGreaterThan(0)
        expect(role.toolNeeds.length).toBeGreaterThan(0)
        roles.push(role)
        continue
      }
      const example = parseExample(raw, file.path, stem(file.path), roles)
      expect(example.title.length).toBeGreaterThan(0)
      expect(example.content.trim().length).toBeGreaterThan(0)
    }
  })

  test('parsing is deterministic and hashes the source bytes', () => {
    const file = manifest().files.find((entry) => entry.path.startsWith('engineering/'))
    if (file === undefined) throw new Error('the snapshot has no engineering role')
    const raw = readFileSync(join(VENDOR, file.path), 'utf8')
    const first = parseRoleAgent(raw, file.path, stem(file.path))
    const second = parseRoleAgent(raw, file.path, stem(file.path))
    expect(second).toEqual(first)
    expect(first.sha256).toBe(sha256(join(VENDOR, file.path)))
  })

  test('one catalog role per engineering file and one example per example file', () => {
    const pinned = manifest()
    const engineering = pinned.files.filter((file) => file.path.startsWith('engineering/'))
    const examples = pinned.files.filter((file) => file.path.startsWith('examples/'))
    expect(AGENCY_CATALOG.roles).toHaveLength(engineering.length)
    expect(AGENCY_CATALOG.examples).toHaveLength(examples.length)
    expect(new Set(AGENCY_CATALOG.roles.map((role) => role.id)).size).toBe(engineering.length)
  })

  test('the generated module is exactly what the snapshot builds', () => {
    const current = readFileSync(GENERATED, 'utf8')
    expect(current).toBe(renderCatalogModule(buildCatalog()))
    expect(AGENCY_CATALOG).toEqual(buildCatalog())
  })

  test('the source never reads a file or the network at run time', () => {
    // The generated catalog is data; everything else is pure code. Tool needs
    // are inferred from text, never fetched from an upstream repository.
    const generated = join(ROOT, 'src', 'generated', 'catalog.ts')
    for (const file of walk(join(ROOT, 'src'))) {
      if (!file.endsWith('.ts') || file === generated) continue
      const source = readFileSync(file, 'utf8')
      expect(source).not.toMatch(/\bfetch\s*\(/)
      expect(source).not.toMatch(/from ['"]node:(fs|http|https|net|child_process)['"]/)
      expect(source).not.toMatch(/require\(['"]node:(fs|http|https|net|child_process)['"]\)/)
    }
  })
})
