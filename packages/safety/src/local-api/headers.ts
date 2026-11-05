/**
 * Response headers for the loopback API (checklist P12/P13). The API answers
 * JSON only, so its policy can deny everything; the desktop UI that S7 serves
 * may use the UI preset.
 */
export const API_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'none'",
  "img-src 'none'",
  "font-src 'none'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export const UI_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'permissions-policy':
    'accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()',
  'cache-control': 'no-store, max-age=0',
  pragma: 'no-cache',
})

export interface ResponseHeaderOptions {
  readonly contentSecurityPolicy?: string
  readonly extra?: Readonly<Record<string, string>>
}

/**
 * Security headers win over `extra`: a route cannot accidentally drop frame
 * protection or the content-type guard.
 */
export function guardResponseHeaders(options: ResponseHeaderOptions = {}): Record<string, string> {
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'content-security-policy': options.contentSecurityPolicy ?? API_CONTENT_SECURITY_POLICY,
  }
  if (options.extra) {
    for (const [name, value] of Object.entries(options.extra)) {
      const key = name.toLowerCase()
      if (key in headers) continue
      headers[key] = value
    }
  }
  // Even a caller-supplied policy keeps frame protection.
  if (!/(?:^|;)\s*frame-ancestors\s/i.test(headers['content-security-policy'] ?? '')) {
    headers['content-security-policy'] = `${headers['content-security-policy']}; frame-ancestors 'none'`
  }
  return headers
}
