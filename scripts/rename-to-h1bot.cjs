#!/usr/bin/env node
/**
 * H1BOT rename script (S0). Renames the vendored OpenCode tree to h1bot.
 *
 * Deliberately NOT a blind find-replace:
 *  - package.json files are handled structurally (name, deps, bin, version, description).
 *  - Source text uses ordered, curated rules with upstream URLs/domains protected.
 *  - Lockfiles, LICENSE and vendor/ (UPSTREAM.md) are never modified.
 *  - patches/ (external-dep patch files keyed by filename) are left intact.
 *
 * Usage: node scripts/rename-to-h1bot.cjs [targetDir] [--dry]
 */
const fs = require('node:fs')
const path = require('node:path')

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const targetArg = args.find((a) => !a.startsWith('--')) || 'packages/opencode-core'
const ROOT = path.resolve(targetArg)

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.turbo',
  'coverage',
  'patches', // external-dependency patch files, filename-keyed
  'vendor', // holds UPSTREAM.md — must stay pristine
])
const SKIP_FILES = new Set(['bun.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'LICENSE'])

// Files that reference the *published* upstream artifacts — the package scope and
// the executable name inside `@opencode/pty-*` — rather than this repo's own
// `h1bot-pty` build. They stay verbatim so a clean install resolves a real package
// and binary. Recorded in docs/VENDORING.md §3.
const SKIP_TEXT = new Set([
  'packages/process-daemon/npm/index.js',
  'packages/process-daemon/script/npm-packages.mjs',
])
const relativePath = (file) => path.relative(ROOT, file).split(path.sep).join('/')
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.zip', '.gz', '.tar', '.node', '.wasm', '.mp4', '.mp3', '.webm', '.avif',
])
const TEXT_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json', '.jsonc', '.css', '.scss',
  '.html', '.md', '.mdx', '.txt', '.yaml', '.yml', '.toml', '.sh', '.sql', '.svg', '.xml', '.example',
  '.env', '.conf', '.dockerignore', '.gitignore', '.gitattributes', '.editorconfig', '.prettierignore',
])

// Longer/more-specific first so nested matches win.
const PROTECT = [
  'github.com/anomalyco/opencode',
  'anomalyco/opencode',
  // Published platform binaries for the local PTY wrapper. These are real npm
  // package names owned upstream; renaming them makes the optional deps
  // unresolvable. Recorded in docs/VENDORING.md §3.
  //
  // The prefix keeps the whole platform-package family upstream, including
  // targets added upstream later. The eight literals are still required:
  // transformManifest matches dependency keys exactly
  // (`PROTECT.includes(key)`), not by prefix. The two files that build the name
  // at runtime (`@opencode/pty-${suffix}`) are in SKIP_TEXT; before that they
  // matched no literal, the generic `@opencode/` rule rewrote them, and a clean
  // install resolved a package that does not exist.
  '@opencode/pty-',
  '@opencode/pty-darwin-arm64',
  '@opencode/pty-darwin-x64',
  '@opencode/pty-linux-arm64-gnu',
  '@opencode/pty-linux-arm64-musl',
  '@opencode/pty-linux-x64-gnu',
  '@opencode/pty-linux-x64-musl',
  '@opencode/pty-win32-arm64',
  '@opencode/pty-win32-x64',
  // Third-party npm packages that merely carry the upstream name.
  '@brendonovich/vite-plugin-opencode',
  'opencode-gitlab-auth',
  'api.opencode.ai',
  'opencode.ai',
  'opencode.com',
  'opencode.dev',
  'opencode.org',
  'opencode-ai',
]

const MARK = '\u0000'
function protect(text) {
  const saved = []
  let out = text
  for (const literal of PROTECT) {
    const token = `${MARK}P${saved.length}${MARK}`
    if (out.includes(literal)) {
      out = out.split(literal).join(token)
      saved.push(literal)
    }
  }
  return { out, saved }
}
function unprotect(text, saved) {
  let out = text
  saved.forEach((literal, i) => {
    out = out.split(`${MARK}P${i}${MARK}`).join(literal)
  })
  return out
}

/** Text transform: ordered rules, upstream references protected. */
function transformText(text) {
  const { out, saved } = protect(text)
  let t = out
  t = t.replace(/@opencode\//g, '@h1bot/')
  t = t.replace(/OPENCODE/g, 'H1BOT') // env prefixes and constants (covers OPENCODE_)
  t = t.replace(/\.opencode\b/g, '.h1bot') // config dir/file: .opencode -> .h1bot
  t = t.replace(/OpenCode/g, 'H1BOT')
  t = t.replace(/Opencode/g, 'H1Bot')
  t = t.replace(/\bopencode\b/g, 'h1bot')
  return unprotect(t, saved)
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

/** Structural manifest transform. */
function transformManifest(file) {
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return false
  }
  const isRootManifest = path.dirname(path.resolve(file)) === ROOT
  if (typeof manifest.name === 'string') {
    if (manifest.name === 'opencode') {
      manifest.name = isRootManifest ? 'h1bot-opencode-core' : 'h1bot'
    } else if (manifest.name.startsWith('@opencode/')) {
      manifest.name = '@h1bot/' + manifest.name.slice('@opencode/'.length)
    }
  }
  manifest.version = '0.0.0'
  for (const field of DEP_FIELDS) {
    const deps = manifest[field]
    if (deps && typeof deps === 'object') {
      const renamed = {}
      for (const [key, value] of Object.entries(deps)) {
        const mapped = key.startsWith('@opencode/') && !PROTECT.includes(key) ? '@h1bot/' + key.slice('@opencode/'.length) : key
        renamed[mapped] = value
      }
      manifest[field] = renamed
    }
  }
  if (typeof manifest.bin === 'string') {
    // single bin path: rewrite the path text, keep the implicit name
  } else if (manifest.bin && typeof manifest.bin === 'object') {
    const renamed = {}
    for (const [key, value] of Object.entries(manifest.bin)) {
      const newKey = transformText(key)
      renamed[newKey] = typeof value === 'string' ? transformText(value) : value
    }
    manifest.bin = renamed
  }
  if (typeof manifest.description === 'string') manifest.description = transformText(manifest.description)
  if (Array.isArray(manifest.keywords)) {
    manifest.keywords = manifest.keywords.map((k) => (typeof k === 'string' ? transformText(k) : k))
  }
  if (manifest.scripts && typeof manifest.scripts === 'object') {
    const renamed = {}
    for (const [key, value] of Object.entries(manifest.scripts)) {
      renamed[transformText(key)] = typeof value === 'string' ? transformText(value) : value
    }
    manifest.scripts = renamed
  }
  // Path-bearing fields carry directory segments (`./providers/opencode/...`) that the
  // dependency pass never sees. Left untouched they point at renamed directories.
  for (const field of ['main', 'module', 'types', 'typesVersions', 'browser', 'files', 'exports', 'imports']) {
    if (manifest[field] !== undefined) manifest[field] = transformPaths(manifest[field])
  }
  if (typeof manifest.bin === 'string') manifest.bin = transformText(manifest.bin)
  if (!dry) fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
  return true
}

function transformPaths(value) {
  if (typeof value === 'string') return transformText(value)
  if (Array.isArray(value)) return value.map(transformPaths)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [transformText(key), transformPaths(child)]))
  }
  return value
}

const stats = { manifests: 0, text: 0, dirs: 0 }
const pathRenames = []

function walk(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(full)
      continue
    }
    if (!entry.isFile()) continue
    if (SKIP_FILES.has(entry.name)) continue
    if (SKIP_TEXT.has(relativePath(full))) continue
    const ext = path.extname(entry.name).toLowerCase()
    if (BINARY_EXT.has(ext)) continue
    let size = 0
    try {
      size = fs.statSync(full).size
    } catch {
      continue
    }
    if (size > 1_500_000) continue

    if (entry.name === 'package.json') {
      if (transformManifest(full)) stats.manifests += 1
      continue
    }
    if (!TEXT_EXT.has(ext) && !entry.name.startsWith('.')) continue
    let content
    try {
      content = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }
    const next = transformText(content)
    if (next !== content) {
      stats.text += 1
      if (!dry) fs.writeFileSync(full, next)
    }
  }
}

/** Rename files/dirs whose own name contains `opencode` (bottom-up). */
function collectPathRenames(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectPathRenames(full)
    if (/opencode/i.test(entry.name)) {
      const newName = entry.name.replace(/\.opencode/g, '.h1bot').replace(/OpenCode/g, 'H1BOT').replace(/opencode/gi, 'h1bot')
      pathRenames.push({ from: full, to: path.join(dir, newName) })
    }
  }
}

console.log(`Renaming vendored tree at ${ROOT}${dry ? ' (DRY RUN)' : ''}`)
walk(ROOT)
collectPathRenames(ROOT)
pathRenames.sort((a, b) => b.from.length - a.from.length) // deepest first
for (const { from, to } of pathRenames) {
  stats.dirs += 1
  if (!dry) {
    try {
      fs.renameSync(from, to)
    } catch (error) {
      console.warn(`  path rename skipped: ${from} -> ${to} (${error.message})`)
    }
  }
}

console.log(`manifests rewritten: ${stats.manifests}`)
console.log(`text files rewritten: ${stats.text}`)
console.log(`paths renamed: ${stats.dirs}`)
