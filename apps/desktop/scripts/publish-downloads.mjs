import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Download hosting wiring for the website (K5).
 *
 * The API never hosts binaries (A9): it signs short-lived URLs to files served
 * from `H1BOT_DOWNLOAD_BASE_URL`. This script turns the built installers into
 * the exact file names, checksums and environment values that endpoint needs,
 * as a manifest the release job can upload next to the artifacts.
 *
 * Usage: node scripts/publish-downloads.mjs <installers-dir> [out-dir]
 */

const INSTALLER_EXTENSIONS = new Set(['.exe', '.dmg'])

/** Prefer the architecture the website should offer when several are present. */
const ARCH_PREFERENCE = ['universal', 'x64', 'arm64']

function artifactScore(file) {
  const lower = file.toLowerCase()
  const index = ARCH_PREFERENCE.findIndex((arch) => lower.includes(`-${arch}.`))
  return index === -1 ? ARCH_PREFERENCE.length : index
}

export function pickArtifact(files, extension) {
  const candidates = files.filter((file) => path.extname(file).toLowerCase() === extension)
  if (candidates.length === 0) return null
  return [...candidates].toSorted((a, b) => artifactScore(a) - artifactScore(b) || a.localeCompare(b))[0]
}

export function toEnv({ version, baseUrl, windows, macos }) {
  return [
    `H1BOT_DOWNLOAD_VERSION=${version}`,
    `H1BOT_DOWNLOAD_BASE_URL=${baseUrl}`,
    `H1BOT_DOWNLOAD_WINDOWS_FILE=${windows.file}`,
    `H1BOT_DOWNLOAD_WINDOWS_SHA256=${windows.sha256}`,
    `H1BOT_DOWNLOAD_MACOS_FILE=${macos.file}`,
    `H1BOT_DOWNLOAD_MACOS_SHA256=${macos.sha256}`,
    '',
  ].join('\n')
}

async function describe(dir, file) {
  const full = path.join(dir, file)
  const buffer = await readFile(full)
  const info = await stat(full)
  return {
    file,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    size: info.size,
  }
}

/** Selects the two published installers and hashes them. */
export async function collectManifest(installersDir, { version, channel, baseUrl }) {
  const entries = await readdir(installersDir)
  const files = entries.filter(
    (file) => INSTALLER_EXTENSIONS.has(path.extname(file).toLowerCase()) && !file.endsWith('.blockmap'),
  )

  const windowsFile = pickArtifact(files, '.exe')
  const macosFile = pickArtifact(files, '.dmg')
  if (windowsFile === null || macosFile === null) {
    throw new Error(`Both a .exe and a .dmg are required in ${installersDir}; found ${files.join(', ') || 'nothing'}`)
  }

  const windows = await describe(installersDir, windowsFile)
  const macos = await describe(installersDir, macosFile)
  return {
    version,
    channel,
    publishedAt: new Date().toISOString(),
    baseUrl,
    files: [
      { platform: 'windows', ...windows },
      { platform: 'macos', ...macos },
    ],
  }
}

async function main() {
  const installersDir = path.resolve(process.argv[2] ?? 'dist/installers')
  const outDir = path.resolve(process.argv[3] ?? 'dist/downloads')
  const version = process.env.H1BOT_VERSION?.trim() || '0.0.0'
  const channel = process.env.H1BOT_CHANNEL?.trim() || 'dev'
  const baseUrl = (process.env.H1BOT_DOWNLOAD_BASE_URL?.trim() || 'https://downloads.h1bot.app').replace(/\/+$/, '')

  const manifest = await collectManifest(installersDir, { version, channel, baseUrl })
  const windows = manifest.files[0]
  const macos = manifest.files[1]

  await mkdir(outDir, { recursive: true })
  await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await writeFile(
    path.join(outDir, 'SHA256SUMS'),
    `${windows.sha256}  ${windows.file}\n${macos.sha256}  ${macos.file}\n`,
    'utf8',
  )
  await writeFile(
    path.join(outDir, 'downloads.env'),
    toEnv({ version, baseUrl, windows, macos }),
    'utf8',
  )

  // Values for the API deployment (see apps/api/src/config.ts). No secret here:
  // H1BOT_DOWNLOAD_SECRET stays in the API environment.
  console.log(toEnv({ version, baseUrl, windows, macos }))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
