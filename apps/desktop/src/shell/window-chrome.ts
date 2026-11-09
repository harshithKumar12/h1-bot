import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Window chrome shared by the main process and the preload (S9).
 *
 * Windows uses a hidden title bar plus the native window-controls overlay, so
 * the fake mac-style dots must be removed and the app content has to leave the
 * overlay height free at the top. macOS keeps its traffic lights and the
 * existing frameless window, so none of this applies there.
 *
 * The overlay colors come from `dist/shell/theme.json`, which the build writes
 * from `@h1bot/design-tokens`. The fallbacks below only cover a missing or
 * malformed file; they are the same token values, not a second palette.
 */

export const DEFAULT_TITLEBAR_HEIGHT = 40
const DEFAULT_TITLEBAR_COLOR = '#2E0A0E' // colors.maroon900
const DEFAULT_TITLEBAR_SYMBOL = '#FCFFFF' // colors.white

export interface TitleBarTheme {
  readonly height: number
  readonly color: string
  readonly symbolColor: string
}

export interface TitleBarInfo {
  /** True when the OS draws the caption buttons over the page (Windows). */
  readonly overlay: boolean
  /** Height the page must keep clear at the top; 0 without an overlay. */
  readonly height: number
}

export function readTitleBarTheme(dir: string): TitleBarTheme {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, 'theme.json'), 'utf8')) as {
      titleBarOverlay?: { height?: unknown; color?: unknown; symbolColor?: unknown }
    }
    const overlay = raw.titleBarOverlay
    if (overlay === undefined || overlay === null) return fallback()
    const height =
      typeof overlay.height === 'number' && Number.isFinite(overlay.height) && overlay.height > 0
        ? Math.round(overlay.height)
        : DEFAULT_TITLEBAR_HEIGHT
    return {
      height,
      color: typeof overlay.color === 'string' ? overlay.color : DEFAULT_TITLEBAR_COLOR,
      symbolColor: typeof overlay.symbolColor === 'string' ? overlay.symbolColor : DEFAULT_TITLEBAR_SYMBOL,
    }
  } catch {
    return fallback()
  }
}

function fallback(): TitleBarTheme {
  return {
    height: DEFAULT_TITLEBAR_HEIGHT,
    color: DEFAULT_TITLEBAR_COLOR,
    symbolColor: DEFAULT_TITLEBAR_SYMBOL,
  }
}

export function usesNativeTitleBarOverlay(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

/** The bridge payload; the renderer can reserve space without a CSS patch. */
export function titleBarInfo(platform: NodeJS.Platform, theme: TitleBarTheme): TitleBarInfo {
  const overlay = usesNativeTitleBarOverlay(platform)
  return { overlay, height: overlay ? theme.height : 0 }
}

/**
 * Applied to the packaged UI on Windows:
 * - remove the fake red/yellow/green dots (the OS draws real caption buttons);
 * - push the app window below the overlay and paint that strip with the same
 *   color, so the native buttons look like part of the chrome;
 * - keep the strip draggable via `#h1bot-titlebar-drag`, which the preload adds.
 */
export function windowsTitleBarCss(theme: TitleBarTheme): string {
  const height = `${theme.height}px`
  return `
:root {
  --h1bot-titlebar-height: ${height};
  --h1bot-titlebar-color: ${theme.color};
}
.stage,
.stage--maximized {
  padding-top: var(--h1bot-titlebar-height) !important;
}
.traffic {
  display: none !important;
}
#h1bot-titlebar-drag {
  position: fixed;
  inset: 0 0 auto 0;
  height: var(--h1bot-titlebar-height);
  background: var(--h1bot-titlebar-color);
  -webkit-app-region: drag;
  z-index: 2147483646;
}
`
}
