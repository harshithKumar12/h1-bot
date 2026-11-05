import { createHmac, timingSafeEqual } from 'node:crypto'
import type { DownloadsConfig } from '../config.js'

/**
 * Signed download links (A9). The API never hosts binaries; it returns short
 * lived signed URLs that a static file host or CDN verifies with the same
 * `H1BOT_DOWNLOAD_SECRET`. `verifyDownloadSignature` is exported so the host
 * side can reuse the exact scheme and tests can assert it.
 */
export interface DownloadLink {
  readonly url: string
  readonly version: string
  readonly sha256?: string
}

export interface DownloadLinks {
  readonly windows: DownloadLink
  readonly macos: DownloadLink
}

function signaturePayload(file: string, expiresAt: number): string {
  return `GET\n/files/${file}\n${expiresAt}`
}

export function signDownload(config: DownloadsConfig, file: string, expiresAt: number): string {
  return createHmac('sha256', config.secret).update(signaturePayload(file, expiresAt)).digest('base64url')
}

export function verifyDownloadSignature(
  config: DownloadsConfig,
  file: string,
  expiresAt: number,
  signature: string,
  now: number,
): boolean {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false
  const expected = Buffer.from(signDownload(config, file, expiresAt), 'utf8')
  const actual = Buffer.from(signature, 'utf8')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function link(config: DownloadsConfig, file: string, sha256: string | null, now: number): DownloadLink {
  const expiresAt = now + config.urlTtlSeconds * 1000
  const base = config.baseUrl.replace(/\/+$/, '')
  const query = `expires=${expiresAt}&signature=${signDownload(config, file, expiresAt)}`
  const url = `${base}/files/${encodeURIComponent(file)}?${query}`
  return sha256 === null
    ? { url, version: config.version }
    : { url, version: config.version, sha256 }
}

export function buildDownloadLinks(config: DownloadsConfig, now: number): DownloadLinks {
  return {
    windows: link(config, config.windows.file, config.windows.sha256, now),
    macos: link(config, config.macos.file, config.macos.sha256, now),
  }
}
