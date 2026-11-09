/**
 * Platform and developer-tool gates (docs/design-desktop.md §1, §4).
 *
 * The renderer never creates the window; it only decides what chrome to draw
 * and where to leave room for the controls the shell owns.
 */

export type DesktopPlatform = 'windows' | 'mac' | 'other'

/** Pure so a test can exercise the mapping without touching `navigator`. */
export function platformFromUserAgent(userAgent: string): DesktopPlatform {
  if (/macintosh|mac os x/i.test(userAgent)) return 'mac'
  if (/windows/i.test(userAgent)) return 'windows'
  return 'other'
}

export function currentPlatform(): DesktopPlatform {
  const userAgent =
    typeof globalThis.navigator?.userAgent === 'string' ? globalThis.navigator.userAgent : ''
  return platformFromUserAgent(userAgent)
}

/**
 * "Motion preview" is hidden unless `H1BOT_DEV_TOOLS=1` (hard requirement 7).
 * Vite only exposes `VITE_`-prefixed variables to the renderer, so the plain
 * name stays absent in a normal build and the rail never renders.
 */
export function devToolsEnabled(env: unknown = import.meta.env): boolean {
  if (typeof env !== 'object' || env === null) return false
  const values = env as Record<string, unknown>
  return (
    values.H1BOT_DEV_TOOLS === '1' ||
    values.H1BOT_DEV_TOOLS === true ||
    values.VITE_H1BOT_DEV_TOOLS === '1' ||
    values.VITE_H1BOT_DEV_TOOLS === true
  )
}
