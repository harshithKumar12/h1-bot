/**
 * Build-time configuration for the desktop app (K1, K3).
 *
 * The packaged app must never guess a backend or a website: both come from the
 * build (`H1BOT_CONTROL_PLANE_URL`, `H1BOT_WEBSITE_URL`), defaulting to the
 * production hosts. Nothing here is a secret and nothing here is loopback.
 *
 * Written to `dist/shell/build-config.json` by `scripts/build-config.mjs` and
 * read by the main process, so a packaged build carries immutable URLs and a
 * dev checkout can point at a local API without editing source.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export interface BuildConfig {
  /** Control plane (apps/api) base URL, e.g. `https://api.h1bot.app`. */
  readonly controlPlaneUrl: string
  /** Public website used for every external link. */
  readonly websiteUrl: string
}

export const DEFAULT_BUILD_CONFIG: BuildConfig = {
  controlPlaneUrl: 'https://api.h1bot.app',
  websiteUrl: 'https://h1bot.app',
}

function usableUrl(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return fallback
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback
    return trimmed.replace(/\/+$/, '')
  } catch {
    return fallback
  }
}

/** Read the emitted file; a missing or malformed file falls back to prod. */
export function readBuildConfig(dir: string): BuildConfig {
  const file = path.join(dir, 'build-config.json')
  if (!existsSync(file)) return DEFAULT_BUILD_CONFIG
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    return {
      controlPlaneUrl: usableUrl(
        typeof raw.controlPlaneUrl === 'string' ? raw.controlPlaneUrl : undefined,
        DEFAULT_BUILD_CONFIG.controlPlaneUrl,
      ),
      websiteUrl: usableUrl(
        typeof raw.websiteUrl === 'string' ? raw.websiteUrl : undefined,
        DEFAULT_BUILD_CONFIG.websiteUrl,
      ),
    }
  } catch {
    return DEFAULT_BUILD_CONFIG
  }
}

/** Renderer origins that may call the local API: the packaged app scheme only. */
export const PACKAGED_ORIGINS = ['h1bot://app'] as const
