/**
 * Emit `dist/shell/build-config.json` before the shell compiles (S9).
 *
 * The packaged app reads backend and website URLs from this file, never from a
 * literal in source, so the same code can ship against staging or production
 * and a release build cannot accidentally talk to localhost.
 *
 * Values come from the build environment:
 *   H1BOT_CONTROL_PLANE_URL  default https://api.h1bot.app
 *   H1BOT_WEBSITE_URL        default https://h1bot.app
 *
 * A malformed value is refused here rather than silently replaced; the shell's
 * reader still falls back to production for a missing or broken file.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { colors } from '@h1bot/design-tokens'
import { DEFAULT_BUILD_CONFIG } from '../src/shell/build-config.ts'

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const outFile = path.join(packageDir, 'dist', 'shell', 'build-config.json')
const themeFile = path.join(packageDir, 'dist', 'shell', 'theme.json')

/** Native caption-button overlay height on Windows (see src/shell/window-chrome.ts). */
const TITLEBAR_HEIGHT = 40

function resolveUrl(name, fallback, env) {
  const raw = env[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${name} is not a URL: ${raw}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${name} must be http(s): ${raw}`)
  }
  if (env.H1BOT_RELEASE === '1' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must be https for a release build: ${raw}`)
  }
  return raw.replace(/\/+$/, '')
}

const config = {
  controlPlaneUrl: resolveUrl('H1BOT_CONTROL_PLANE_URL', DEFAULT_BUILD_CONFIG.controlPlaneUrl, process.env),
  websiteUrl: resolveUrl('H1BOT_WEBSITE_URL', DEFAULT_BUILD_CONFIG.websiteUrl, process.env),
}

mkdirSync(path.dirname(outFile), { recursive: true })
writeFileSync(outFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
// Window chrome colors come from the design tokens, not a literal in the shell.
// The renderer and the OS overlay then cannot drift into two different palettes.
// The overlay itself is transparent: the page paints the strip (maroon), so the
// native white symbols sit on the app background instead of an OS-painted bar.
const theme = {
  titleBarOverlay: {
    height: TITLEBAR_HEIGHT,
    color: 'rgba(0, 0, 0, 0)',
    symbolColor: colors.white,
  },
  windowBackground: colors.maroon900,
}
writeFileSync(themeFile, `${JSON.stringify(theme, null, 2)}\n`, 'utf8')
console.log(`[build-config] ${path.relative(packageDir, outFile)}: ${config.controlPlaneUrl} / ${config.websiteUrl}`)
console.log(
  `[build-config] ${path.relative(packageDir, themeFile)}: overlay ${theme.titleBarOverlay.color}, symbols ${theme.titleBarOverlay.symbolColor}`,
)
