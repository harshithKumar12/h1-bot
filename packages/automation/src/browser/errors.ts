import { FatalError } from '@h1bot/contracts'

/**
 * Stable machine codes for browser-driver failures (X4/FB7). They are safe to
 * show in the app and never contain page content, input text or credentials.
 */
export type BrowserErrorCode =
  | 'browser_disabled'
  | 'browser_not_running'
  | 'browser_launch_failed'
  | 'browser_cdp_error'
  | 'browser_navigation_timeout'
  | 'browser_host_not_allowed'
  | 'browser_action_blocked'
  | 'browser_action_denied'
  | 'browser_takeover_active'
  | 'browser_takeover_not_held'
  | 'browser_takeover_already_held'
  | 'browser_element_missing'
  | 'browser_script_refused'
  | 'browser_screenshot_failed'

export class BrowserError extends FatalError {
  override readonly code: BrowserErrorCode

  constructor(code: BrowserErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'BrowserError'
    this.code = code
  }
}

export function isBrowserError(error: unknown): error is BrowserError {
  return error instanceof BrowserError
}
