import { describe, expect, test } from 'bun:test'
import { loadConfig } from '../src/config.js'
import { buildDownloadLinks, signDownload, verifyDownloadSignature } from '../src/domain/downloads.js'
import { bodyOf, call, createHarness } from './support/harness.js'

const NOW = 1_760_000_000_000

function parseLink(url: string): { file: string; expires: number; signature: string } {
  const parsed = new URL(url)
  const file = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '')
  return {
    file,
    expires: Number(parsed.searchParams.get('expires')),
    signature: parsed.searchParams.get('signature') ?? '',
  }
}

describe('download links', () => {
  test('returns a signed link for both platforms without authentication', async () => {
    const harness = createHarness()
    const result = await call(harness, 'GET', '/downloads')

    expect(result.status).toBe(200)
    const body = bodyOf<{ windows: { url: string; version: string }; macos: { url: string; version: string } }>(result)
    expect(body.windows.version).toBe('0.0.0')
    expect(body.windows.url).toContain('.exe')
    expect(body.macos.url).toContain('.dmg')

    for (const link of [body.windows, body.macos]) {
      const { file, expires, signature } = parseLink(link.url)
      expect(expires).toBe(harness.clock.now() + harness.config.downloads.urlTtlSeconds * 1000)
      expect(verifyDownloadSignature(harness.config.downloads, file, expires, signature, harness.clock.now())).toBe(true)
    }
  })

  test('includes the sha256 when one is configured', () => {
    const config = loadConfig({ H1BOT_DOWNLOAD_WINDOWS_SHA256: 'b'.repeat(64) })
    const links = buildDownloadLinks(config.downloads, NOW)
    expect(links.windows.sha256).toBe('b'.repeat(64))
    expect(links.macos.sha256).toBeUndefined()
  })

  test('signature is bound to the file, expiry and secret', () => {
    const config = loadConfig({}).downloads
    const signature = signDownload(config, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000)

    expect(verifyDownloadSignature(config, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000, signature, NOW)).toBe(true)
    expect(verifyDownloadSignature(config, 'h1bot-0.0.0-macos-arm64.dmg', NOW + 1000, signature, NOW)).toBe(false)
    expect(verifyDownloadSignature(config, 'h1bot-0.0.0-windows-x64.exe', NOW + 2000, signature, NOW)).toBe(false)
    expect(verifyDownloadSignature(config, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000, signature, NOW + 2000)).toBe(false)

    const other = loadConfig({ H1BOT_DOWNLOAD_SECRET: 'another-secret' }).downloads
    expect(verifyDownloadSignature(config, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000, signature, NOW)).toBe(true)
    expect(
      verifyDownloadSignature(other, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000, signDownload(other, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000), NOW),
    ).toBe(true)
    expect(verifyDownloadSignature(other, 'h1bot-0.0.0-windows-x64.exe', NOW + 1000, signature, NOW)).toBe(false)
  })
})
