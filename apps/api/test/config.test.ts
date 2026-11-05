import { describe, expect, test } from 'bun:test'
import { loadConfig } from '../src/config.js'

const REQUIRED_PRODUCTION = {
  NODE_ENV: 'production',
  H1BOT_TOKEN_SECRET: 'prod-token-secret',
  H1BOT_PAIRING_SECRET: 'prod-pairing-secret',
  H1BOT_WEBHOOK_SECRET: 'prod-webhook-secret',
  H1BOT_DOWNLOAD_SECRET: 'prod-download-secret',
}

describe('config', () => {
  test('development fallbacks keep local runs working', () => {
    const config = loadConfig({})
    expect(config.tokenSecret.length).toBeGreaterThan(0)
    expect(config.pairingSecret.length).toBeGreaterThan(0)
    expect(config.accessTokenTtlSeconds).toBe(3600)
    expect(config.sessionTtlSeconds).toBe(30 * 24 * 60 * 60)
    expect(config.pairingCodeTtlSeconds).toBe(600)
    expect(config.trustedProxyHops).toBe(0)
    expect(config.payment.provider).toBe('fake')
    expect(config.payment.checkoutBaseUrl).toBe('https://billing.h1bot.local')
    expect(config.payment.checkoutTtlSeconds).toBe(1800)
    expect(config.downloads.version).toBe('0.0.0')
    expect(config.downloads.windows.file).toContain('.exe')
    expect(config.downloads.macos.file).toContain('.dmg')
  })

  test('production requires every secret', () => {
    for (const missing of [
      'H1BOT_TOKEN_SECRET',
      'H1BOT_PAIRING_SECRET',
      'H1BOT_WEBHOOK_SECRET',
      'H1BOT_DOWNLOAD_SECRET',
    ] as const) {
      const env: Record<string, string> = { ...REQUIRED_PRODUCTION }
      delete env[missing]
      expect(() => loadConfig(env)).toThrow(missing)
    }
  })

  test('reads overrides and validates sha256 values', () => {
    const config = loadConfig({
      H1BOT_DOWNLOAD_VERSION: '1.2.3',
      H1BOT_DOWNLOAD_WINDOWS_SHA256: 'A'.repeat(64),
      H1BOT_PAYMENT_PROVIDER: 'fake',
      H1BOT_ACCESS_TOKEN_TTL_SECONDS: '120',
      H1BOT_PAIRING_CODE_TTL_SECONDS: '300',
      H1BOT_TRUSTED_PROXY_HOPS: '2',
      H1BOT_PAIRING_SECRET: 'unit-pairing-secret',
      H1BOT_CHECKOUT_BASE_URL: 'https://billing.example.com/',
      H1BOT_CHECKOUT_TTL_SECONDS: '900',
    })
    expect(config.downloads.version).toBe('1.2.3')
    expect(config.downloads.windows.file).toContain('1.2.3')
    expect(config.downloads.windows.sha256).toBe('a'.repeat(64))
    expect(config.accessTokenTtlSeconds).toBe(120)
    expect(config.pairingCodeTtlSeconds).toBe(300)
    expect(config.trustedProxyHops).toBe(2)
    expect(config.pairingSecret).toBe('unit-pairing-secret')
    expect(config.payment.checkoutBaseUrl).toBe('https://billing.example.com/')
    expect(config.payment.checkoutTtlSeconds).toBe(900)

    expect(() => loadConfig({ H1BOT_DOWNLOAD_MACOS_SHA256: 'nope' })).toThrow(/sha256/i)
  })

  test('trusted proxy hops are a plain non-negative integer', () => {
    for (const value of ['-1', 'two', '1.5', '']) {
      expect(loadConfig({ H1BOT_TRUSTED_PROXY_HOPS: value }).trustedProxyHops).toBe(0)
    }
    for (const [value, expected] of [
      ['0', 0],
      ['1', 1],
      ['2', 2],
    ] as const) {
      expect(loadConfig({ H1BOT_TRUSTED_PROXY_HOPS: value }).trustedProxyHops).toBe(expected)
    }
  })
})
