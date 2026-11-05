import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectManifest, pickArtifact, toEnv } from '../scripts/publish-downloads.mjs'

describe('download hosting wiring (K5)', () => {
  it('prefers the artifact the website should offer', () => {
    const files = [
      'h1bot-0.0.0-macos-x64.dmg',
      'h1bot-0.0.0-macos-arm64.dmg',
      'h1bot-0.0.0-macos-universal.dmg',
      'h1bot-0.0.0-windows-x64.exe',
      'h1bot-0.0.0-windows-arm64.exe',
    ]
    expect(pickArtifact(files, '.dmg')).toBe('h1bot-0.0.0-macos-universal.dmg')
    expect(pickArtifact(files, '.exe')).toBe('h1bot-0.0.0-windows-x64.exe')
    expect(pickArtifact(['README.txt'], '.exe')).toBeNull()
  })

  it('emits exactly the environment names apps/api reads', () => {
    const env = toEnv({
      version: '0.0.0',
      baseUrl: 'https://downloads.h1bot.app',
      windows: { file: 'h1bot-0.0.0-windows-x64.exe', sha256: 'aa' },
      macos: { file: 'h1bot-0.0.0-macos-universal.dmg', sha256: 'bb' },
    })
    expect(env).toContain('H1BOT_DOWNLOAD_VERSION=0.0.0')
    expect(env).toContain('H1BOT_DOWNLOAD_BASE_URL=https://downloads.h1bot.app')
    expect(env).toContain('H1BOT_DOWNLOAD_WINDOWS_FILE=h1bot-0.0.0-windows-x64.exe')
    expect(env).toContain('H1BOT_DOWNLOAD_WINDOWS_SHA256=aa')
    expect(env).toContain('H1BOT_DOWNLOAD_MACOS_FILE=h1bot-0.0.0-macos-universal.dmg')
    expect(env).toContain('H1BOT_DOWNLOAD_MACOS_SHA256=bb')
  })

  it('hashes both installers and ignores update metadata', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'h1bot-downloads-'))
    try {
      await writeFile(path.join(dir, 'h1bot-0.0.0-windows-x64.exe'), 'exe-bytes')
      await writeFile(path.join(dir, 'h1bot-0.0.0-windows-x64.exe.blockmap'), 'blockmap')
      await writeFile(path.join(dir, 'h1bot-0.0.0-macos-universal.dmg'), 'dmg-bytes')
      await writeFile(path.join(dir, 'latest.yml'), 'channel: dev')

      const manifest = await collectManifest(dir, {
        version: '0.0.0',
        channel: 'prod',
        baseUrl: 'https://downloads.h1bot.app',
      })

      expect(manifest.files.map((file: { platform: string }) => file.platform)).toEqual([
        'windows',
        'macos',
      ])
      expect(manifest.files[0].file).toBe('h1bot-0.0.0-windows-x64.exe')
      expect(manifest.files[0].size).toBe(Buffer.byteLength('exe-bytes'))
      expect(manifest.files[0].sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(manifest.files[1].file).toBe('h1bot-0.0.0-macos-universal.dmg')
      expect(manifest.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses to publish when one platform is missing', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'h1bot-downloads-'))
    try {
      await writeFile(path.join(dir, 'h1bot-0.0.0-windows-x64.exe'), 'exe-bytes')
      await expect(
        collectManifest(dir, { version: '0.0.0', channel: 'prod', baseUrl: 'https://downloads.h1bot.app' }),
      ).rejects.toThrow(/Both a \.exe and a \.dmg are required/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
