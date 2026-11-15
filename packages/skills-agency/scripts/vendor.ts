/**
 * Copy a pinned `agency-agents` snapshot into `vendor/agency-agents`.
 *
 * Scope is the engineering division and the examples folder only. Anything
 * whose path or file name contains "nexus" is refused and recorded in the
 * manifest. The source commit is read from git, never from the network at run
 * time: this script is the only place that talks to an upstream checkout, and
 * the committed vendor tree is what builds and tests use.
 *
 *   bun run scripts/vendor.ts --from D:\Temp\opencode\agency-agents-src
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET = join(ROOT, 'vendor', 'agency-agents')
const DIVISIONS = ['engineering', 'examples'] as const
const NEXUS = /nexus/i

interface ManifestFile {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export interface VendorManifest {
  readonly repository: string
  readonly commit: string
  readonly license: string
  readonly scope: readonly string[]
  readonly excluded: readonly string[]
  readonly files: readonly ManifestFile[]
}

function argument(name: string): string | null {
  const index = process.argv.indexOf(name)
  if (index === -1) return null
  const value = process.argv[index + 1]
  return value === undefined || value.startsWith('--') ? null : value
}

function walk(directory: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

function fileHash(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

export function vendor(from: string, target: string = TARGET): VendorManifest {
  const repository = 'https://github.com/msitarzewski/agency-agents'
  const commit = execFileSync('git', ['-C', from, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a pinned commit: ${commit}`)

  const sourceLicense = join(from, 'LICENSE')
  statSync(sourceLicense)

  const files: ManifestFile[] = []
  const excluded: string[] = []
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })

  for (const division of DIVISIONS) {
    const sourceDir = join(from, division)
    statSync(sourceDir)
    for (const source of walk(sourceDir)) {
      const path = toPosix(relative(from, source))
      if (NEXUS.test(path)) {
        excluded.push(path)
        continue
      }
      const destination = join(target, path)
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(source, destination)
      files.push({
        path,
        sha256: fileHash(destination),
        bytes: statSync(destination).size,
      })
    }
  }

  copyFileSync(sourceLicense, join(target, 'LICENSE'))

  files.sort((left, right) => left.path.localeCompare(right.path))
  const manifest: VendorManifest = {
    repository,
    commit,
    license: 'MIT',
    scope: [...DIVISIONS].map((division) => `${division}/**/*.md`),
    excluded: excluded.toSorted(),
    files,
  }
  writeFileSync(join(target, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return manifest
}

if (import.meta.main) {
  const from = argument('--from')
  if (from === null) {
    console.error('usage: bun run scripts/vendor.ts --from <upstream checkout> [--target <dir>]')
    process.exit(2)
  }
  const target = argument('--target') ?? TARGET
  const manifest = vendor(resolve(from), resolve(target))
  console.log(
    `vendored ${manifest.files.length} files from ${manifest.repository}@${manifest.commit}` +
      (manifest.excluded.length === 0 ? '' : ` (excluded ${manifest.excluded.join(', ')})`),
  )
}
