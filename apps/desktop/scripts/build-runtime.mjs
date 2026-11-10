/**
 * Build the local runtime the packaged app ships (S9).
 *
 * Output: `build/runtime/` — copied by electron-builder (`extraResources`) to
 * `<install>/resources/runtime/`, i.e. `process.resourcesPath/runtime` at run
 * time. It contains:
 *
 *   h1bot-runtime[.exe]   the Bun runtime, renamed; runs the server script
 *   server.js           the loopback runtime server, one bundle
 *   packages/           the vendored SDK bundle, at the path the server
 *                       resolves by URL relative to itself
 *   node_modules/       the few packages that must stay external
 *   manifest.json       versions and the entry path, for the shell and support
 *
 * Why not a single `bun build --compile` binary: the harness adapter loads the
 * vendored SDK with `import(new URL('…/sdk/src/index.ts', import.meta.url))`.
 * A compiled binary reports `file:///B:/~BUN/root/…` and cannot see files beside
 * itself, so that import resolves into a non-existent virtual path. Shipping the
 * runtime plus real files keeps the documented import-by-URL seam intact.
 *
 * Run from `apps/desktop`: `bun run build:runtime` (part of `bun run package`).
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const repoRoot = path.resolve(packageDir, '..', '..')
const outDir = path.join(packageDir, 'build', 'runtime')
const stage = path.join(packageDir, 'build', 'stage')
const vendored = path.join(repoRoot, 'packages', 'opencode-core')

const SDK_REL = path.join('packages', 'opencode-core', 'packages', 'sdk', 'src')
const SERVER_REL = path.join('packages', 'harness-adapter', 'src', 'core')
const STAGE_HINT =
  'Install the vendored dependencies with "bun install" inside packages/opencode-core, then re-run "bun run build:runtime".'

function fail(message) {
  console.error(`[build-runtime] ${message}`)
  process.exit(1)
}

function runBun(args) {
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit', shell: false })
  if (result.status !== 0) fail(`bun ${args.join(' ')} failed (exit ${result.status})`)
}

function requirePath(target, hint) {
  if (!existsSync(target)) fail(`missing ${path.relative(repoRoot, target) || target}.\n${hint}`)
  return target
}

/** `bun build` emits `import"ws";` while the re-export shim refers to `ws2`. */
function fixWsImport(file) {
  const text = readFileSync(file, 'utf8')
  if (!text.includes('import"ws";')) return false
  writeFileSync(file, text.replaceAll('import"ws";', 'import * as ws2 from "ws";'))
  return true
}

/**
 * Find an installed package in the vendored tree. The vendored repo is not part
 * of the root workspace, so its `node_modules` is the `.bun` isolated layout:
 * packages live under `node_modules/.bun/<name>@<version>/node_modules/<name>`.
 */
function findPackageDir(name) {
  const direct = [
    path.join(vendored, 'node_modules', name),
    ...['core', 'sdk', 'server', 'ai', 'util', 'schema'].map((pkg) =>
      path.join(vendored, 'packages', pkg, 'node_modules', name),
    ),
  ]
  for (const candidate of direct) if (existsSync(candidate)) return candidate
  const bunDir = path.join(vendored, 'node_modules', '.bun')
  if (!existsSync(bunDir)) return null
  const prefix = `${name.replace('/', '+')}@`
  for (const entry of readdirSync(bunDir)) {
    if (!entry.startsWith(prefix)) continue
    const nested = path.join(bunDir, entry, 'node_modules', name)
    if (existsSync(nested)) return nested
  }
  return null
}

function copyPackage(name, dest) {
  const source = findPackageDir(name) ?? fail(`cannot find ${name}.\n${STAGE_HINT}`)
  mkdirSync(path.dirname(dest), { recursive: true })
  // `dereference` because the isolated install links packages by symlink and
  // the packaged tree must be real files (no links on Windows without rights).
  cpSync(source, dest, { recursive: true, dereference: true })
}

function directorySize(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? directorySize(full) : statSync(full).size
  }
  return total
}

rmSync(stage, { recursive: true, force: true })
rmSync(outDir, { recursive: true, force: true })
mkdirSync(path.join(stage, SDK_REL), { recursive: true })
mkdirSync(path.join(stage, SERVER_REL), { recursive: true })

// 1. The vendored SDK, bundled for Bun. It is loaded by URL from the harness
//    adapter, so the file name must stay `index.ts` (the documented seam).
runBun([
  'build',
  path.join('packages', 'opencode-core', 'packages', 'sdk', 'src', 'index.ts'),
  '--target=bun',
  '--external',
  'bun-pty',
  '--outdir',
  path.join(stage, SDK_REL),
])
const sdkBundle = path.join(stage, SDK_REL, 'bundle.js')
cpSync(requirePath(path.join(stage, SDK_REL, 'index.js'), STAGE_HINT), sdkBundle)
rmSync(path.join(stage, SDK_REL, 'index.js'))
if (!fixWsImport(sdkBundle)) fail('the SDK bundle no longer needs the ws shim; review scripts/build-runtime.mjs')
writeFileSync(
  path.join(stage, SDK_REL, 'index.ts'),
  [
    '// Packaging shim written by apps/desktop/scripts/build-runtime.mjs.',
    '// The harness adapter imports this exact path by URL; the code is the',
    '// prebuilt bundle next to it.',
    'export * from "./bundle.js"',
    '',
  ].join('\n'),
)

// 2. The runtime server. Its bundle keeps the adapter's SDK URL relative to
//    itself, so it has to sit where the adapter would be in the repo tree.
runBun([
  'build',
  path.join('packages', 'runtime-server', 'src', 'desktop-entry.ts'),
  '--target=bun',
  '--external',
  'bun-pty',
  '--outfile',
  path.join(stage, SERVER_REL, 'server.js'),
])
requirePath(path.join(stage, SERVER_REL, 'server.js'), STAGE_HINT)

// 3. Packages that cannot be bundled: the PTY native library pair and `ws`.
//    The PTY package name is the one `@h1bot/pty` resolves at run time, so it
//    has to match the platform (and glibc flavour) this build runs on.
const ptyTarget = [process.platform, process.arch, process.platform === 'linux' ? 'gnu' : '']
  .filter(Boolean)
  .join('-')
const ptyPackage = `@opencode/pty-${ptyTarget}`
copyPackage('ws', path.join(stage, 'node_modules', 'ws'))
copyPackage('bun-pty', path.join(stage, 'node_modules', 'bun-pty'))
copyPackage(ptyPackage, path.join(stage, 'node_modules', '@opencode', `pty-${ptyTarget}`))
const ptyShim = path.join(vendored, 'packages', 'process-daemon', 'npm')
mkdirSync(path.join(stage, 'node_modules', '@h1bot', 'pty'), { recursive: true })
for (const file of ['index.js', 'index.d.ts', 'package.json']) {
  cpSync(path.join(ptyShim, file), path.join(stage, 'node_modules', '@h1bot', 'pty', file))
}

// 4. The Bun runtime, renamed. Shipping it (instead of compiling one) is what
//    keeps file-relative resolution working; see the header. The name has no
//    `.exe` on macOS/Linux; `runtimeName` is what the shell spawns from the
//    manifest, so the extension only has to be right for the host.
const bunBinary = process.execPath
if (!/^bun(\.exe)?$/i.test(path.basename(bunBinary))) {
  fail(`build:runtime must run under Bun (got ${bunBinary})`)
}
const runtimeName = process.platform === 'win32' ? 'h1bot-runtime.exe' : 'h1bot-runtime'
cpSync(bunBinary, path.join(stage, runtimeName))

// 5. Manifest for the shell and for support.
const manifest = {
  version: JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')).version,
  builtAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  runtime: runtimeName,
  entry: path.join(SERVER_REL, 'server.js').split(path.sep).join('/'),
  bun: spawnSync(bunBinary, ['--version'], { encoding: 'utf8' }).stdout.trim(),
}
writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

cpSync(stage, outDir, { recursive: true })
console.log(
  `[build-runtime] wrote ${path.relative(repoRoot, outDir)} (${(directorySize(outDir) / (1024 * 1024)).toFixed(1)} MB)`,
)
