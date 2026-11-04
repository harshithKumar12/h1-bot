/**
 * OS detection for the download buttons (CHECKLIST W3).
 *
 * The control-plane contract (`Downloads`) carries two installers: a `.exe` for
 * Windows and a `.dmg` for macOS. Detection only decides which one is presented
 * first; both stay reachable, so a wrong guess never hides a download.
 *
 * This reads the user agent, plus the user-agent client hints where the browser
 * exposes them. Nothing is sent anywhere and nothing is stored.
 */

export type Platform = 'windows' | 'macos' | 'unknown'
export type MacArchitecture = 'apple-silicon' | 'intel' | 'unknown'

export interface DetectedPlatform {
  readonly platform: Platform
  readonly label: string
  readonly macArchitecture: MacArchitecture
}

const UNKNOWN: DetectedPlatform = {
  platform: 'unknown',
  label: 'your computer',
  macArchitecture: 'unknown',
}

export function detectPlatform(userAgent: string, platformHint = ''): DetectedPlatform {
  const ua = userAgent.toLowerCase()
  const hint = platformHint.toLowerCase()

  // iPadOS reports a Macintosh user agent; it is not a macOS desktop.
  if (/ipad/.test(ua) || (hint === 'macintel' && /mobile/.test(ua))) return UNKNOWN
  if (/iphone|ipod|android|windows phone|cros/.test(ua)) return UNKNOWN

  if (/win(dows|64|32|nt)/.test(ua) || hint === 'win32' || hint === 'win64') {
    return { platform: 'windows', label: 'Windows', macArchitecture: 'unknown' }
  }

  if (/mac os x|macintosh/.test(ua) || hint.startsWith('mac')) {
    return {
      platform: 'macos',
      label: 'macOS',
      macArchitecture: guessMacArchitecture(ua),
    }
  }

  return UNKNOWN
}

function guessMacArchitecture(ua: string): MacArchitecture {
  // Every macOS user agent says "Intel Mac OS X", including Apple Silicon
  // machines, so that substring proves nothing. Only an explicit architecture
  // hint (or a native user agent) can decide.
  if (/arm64|aarch64/.test(ua)) return 'apple-silicon'
  return 'unknown'
}

export function detectFromBrowser(): DetectedPlatform {
  if (typeof navigator === 'undefined') return UNKNOWN
  const hints = navigator.userAgentData
  const detected = detectPlatform(navigator.userAgent ?? '', hints?.platform ?? '')
  if (detected.platform !== 'macos') return detected
  if (hints?.architecture === 'arm') return { ...detected, macArchitecture: 'apple-silicon' }
  if (hints?.architecture === 'x86') return { ...detected, macArchitecture: 'intel' }
  return detected
}
