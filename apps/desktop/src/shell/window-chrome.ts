import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Window chrome shared by the main process and the preload (S9).
 *
 * Windows uses a hidden title bar plus the native window-controls overlay, so
 * the fake mac-style dots must be removed and the app content has to leave the
 * overlay height free at the top. macOS uses `hiddenInset`: the OS draws the
 * traffic lights over the page, so the same fake dots are hidden and the same
 * strip is reserved. Linux keeps the frameless window with its own controls.
 *
 * The overlay is transparent and its symbols are white (the design token for
 * text on the maroon window background). Colors come from
 * `dist/shell/theme.json`, which the build writes from `@h1bot/design-tokens`;
 * the fallbacks below are the same token values, not a second palette.
 */

export const DEFAULT_TITLEBAR_HEIGHT = 40
const DEFAULT_OVERLAY_COLOR = 'rgba(0, 0, 0, 0)'
const DEFAULT_SYMBOL_COLOR = '#FCFFFF' // colors.white
const DEFAULT_BACKGROUND_COLOR = '#2E0A0E' // colors.maroon900

export interface TitleBarTheme {
  /** Height of the native control strip, in CSS pixels. */
  readonly height: number
  /** Transparent overlay color: the page paints the strip, not the OS. */
  readonly color: string
  readonly symbolColor: string
  /** Opaque window background, used before the page paints. */
  readonly backgroundColor: string
}

export interface NativeWindowControls {
  /** True when the OS draws a window-controls overlay over the page (Windows). */
  readonly overlay: boolean
  /** True when the OS draws traffic lights over the page (macOS). */
  readonly inset: boolean
  /** Height the page must keep clear at the top; 0 when the page owns the frame. */
  readonly height: number
}

export function readTitleBarTheme(dir: string): TitleBarTheme {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, 'theme.json'), 'utf8')) as {
      titleBarOverlay?: { height?: unknown; color?: unknown; symbolColor?: unknown }
      windowBackground?: unknown
    }
    const overlay = raw.titleBarOverlay
    if (overlay === undefined || overlay === null) return fallback()
    const height =
      typeof overlay.height === 'number' && Number.isFinite(overlay.height) && overlay.height > 0
        ? Math.round(overlay.height)
        : DEFAULT_TITLEBAR_HEIGHT
    return {
      height,
      color: typeof overlay.color === 'string' ? overlay.color : DEFAULT_OVERLAY_COLOR,
      symbolColor: typeof overlay.symbolColor === 'string' ? overlay.symbolColor : DEFAULT_SYMBOL_COLOR,
      backgroundColor:
        typeof raw.windowBackground === 'string' ? raw.windowBackground : DEFAULT_BACKGROUND_COLOR,
    }
  } catch {
    return fallback()
  }
}

function fallback(): TitleBarTheme {
  return {
    height: DEFAULT_TITLEBAR_HEIGHT,
    color: DEFAULT_OVERLAY_COLOR,
    symbolColor: DEFAULT_SYMBOL_COLOR,
    backgroundColor: DEFAULT_BACKGROUND_COLOR,
  }
}

export function nativeWindowControls(
  platform: NodeJS.Platform,
  theme: TitleBarTheme,
): NativeWindowControls {
  if (platform === 'win32') return { overlay: true, inset: false, height: theme.height }
  if (platform === 'darwin') return { overlay: false, inset: true, height: theme.height }
  return { overlay: false, inset: false, height: 0 }
}

/**
 * Applied when the OS draws the window controls (Windows overlay, macOS inset):
 * - remove the fake red/yellow/green dots, which would duplicate the real ones;
 * - keep the top `height` px clear for the OS controls;
 * - add a drag strip (`#h1bot-titlebar-drag`, added by the preload) so the
 *   window can still be moved by the exposed strip. It is transparent: the
 *   window body paints the strip, and the overlay itself is transparent.
 */
export function windowControlsCss(theme: TitleBarTheme): string {
  const height = `${theme.height}px`
  return `
:root {
  --h1bot-titlebar-height: ${height};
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
  background: transparent;
  -webkit-app-region: drag;
  z-index: 2147483646;
}
`
}
