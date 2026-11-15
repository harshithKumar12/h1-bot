/**
 * Runtime configuration for the control-plane API.
 *
 * Secrets come from the environment only. Nothing here is ever logged; see
 * `bin/serve.ts`, which prints the bind address and the provider name only.
 */

export interface PaymentConfig {
  /** Name of the payment-provider adapter (see `adapters/payment`). */
  readonly provider: string
  /** Shared secret used to verify provider webhook signatures. */
  readonly webhookSecret: string
  /** Origin of the provider's hosted billing pages (checkout and portal). */
  readonly checkoutBaseUrl: string
  /** How long a hosted checkout stays valid. */
  readonly checkoutTtlSeconds: number
  /** Razorpay (DECISIONS 2): present only when `provider` is `razorpay`. */
  readonly razorpay: RazorpayConfig | null
}

export interface RazorpayConfig {
  /** API key id; the key secret stays in the environment, never in a log. */
  readonly keyId: string
  readonly keySecret: string
  /** Razorpay plan ids for the two paid plans (env-provided). */
  readonly monthlyPlanId: string
  readonly yearlyPlanId: string
  /** Hosted page for plan changes; Razorpay ships no billing portal. */
  readonly portalUrl: string | null
  readonly apiBaseUrl: string
}

export interface DownloadArtifactConfig {
  /** File name served under `baseUrl`. */
  readonly file: string
  readonly sha256: string | null
}

export interface DownloadsConfig {
  readonly baseUrl: string
  readonly version: string
  /** Lifetime of a signed download URL. */
  readonly urlTtlSeconds: number
  readonly secret: string
  readonly windows: DownloadArtifactConfig
  readonly macos: DownloadArtifactConfig
}

export interface FeedbackConfig {
  /** Feature flag for `/feedback`, `/waitlist` and the admin CSV export. */
  readonly enabled: boolean
  /** Bearer token for the CSV export. Environment only; never logged. */
  readonly adminToken: string | null
}

export interface ApiConfig {
  readonly tokenSecret: string
  /** HMAC key for pairing-code hashes; codes are never stored in plaintext. */
  readonly pairingSecret: string
  readonly accessTokenTtlSeconds: number
  readonly sessionTtlSeconds: number
  readonly pairingCodeTtlSeconds: number
  /** Lifetime of the device credential issued by `POST /device/pair`. */
  readonly deviceTokenTtlSeconds: number
  /**
   * Number of reverse proxies in front of the API. `0` means the deployment is
   * direct and `X-Forwarded-For` is ignored for per-IP rate limits.
   */
  readonly trustedProxyHops: number
  readonly payment: PaymentConfig
  readonly downloads: DownloadsConfig
  readonly feedback: FeedbackConfig
}

/** Development-only defaults. `loadConfig` refuses them when NODE_ENV=production. */
const DEV_TOKEN_SECRET = 'dev-only-token-secret-change-me'
const DEV_PAIRING_SECRET = 'dev-only-pairing-secret-change-me'
const DEV_DOWNLOAD_SECRET = 'dev-only-download-secret-change-me'
const DEV_WEBHOOK_SECRET = 'dev-only-webhook-secret-change-me'

function readString(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? fallback : trimmed
}

function readBool(value: string | undefined, fallback: boolean): boolean {
  const trimmed = value?.trim().toLowerCase()
  if (trimmed === undefined || trimmed === '') return fallback
  if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'on') return true
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'no' || trimmed === 'off') return false
  return fallback
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return fallback
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

/** Zero is meaningful here (`0` means "no proxy"), so it is not "fall back". */
function readNonNegativeInt(value: string | undefined, fallback: number): number {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return fallback
  if (!/^\d+$/.test(trimmed)) return fallback
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback
}

function readSha256(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return null
  if (!/^[a-f0-9]{64}$/i.test(trimmed)) {
    throw new Error('Download sha256 values must be 64 hex characters')
  }
  return trimmed.toLowerCase()
}

/**
 * Reads configuration from an environment map. Throws when a required secret is
 * missing in production instead of silently falling back to a shared value.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const production = env.NODE_ENV === 'production'
  const tokenSecret = readString(env.H1BOT_TOKEN_SECRET, production ? '' : DEV_TOKEN_SECRET)
  const pairingSecret = readString(env.H1BOT_PAIRING_SECRET, production ? '' : DEV_PAIRING_SECRET)
  const webhookSecret = readString(env.H1BOT_WEBHOOK_SECRET, production ? '' : DEV_WEBHOOK_SECRET)
  const downloadSecret = readString(env.H1BOT_DOWNLOAD_SECRET, production ? '' : DEV_DOWNLOAD_SECRET)
  const feedbackEnabled = readBool(env.H1BOT_FEEDBACK_ENABLED, false)
  const feedbackAdminToken = readString(env.H1BOT_FEEDBACK_ADMIN_TOKEN, '') || null

  if (tokenSecret === '') throw new Error('H1BOT_TOKEN_SECRET is required in production')
  if (pairingSecret === '') throw new Error('H1BOT_PAIRING_SECRET is required in production')
  if (webhookSecret === '') throw new Error('H1BOT_WEBHOOK_SECRET is required in production')
  if (downloadSecret === '') throw new Error('H1BOT_DOWNLOAD_SECRET is required in production')
  if (production && feedbackEnabled && feedbackAdminToken === null) {
    throw new Error(
      'H1BOT_FEEDBACK_ADMIN_TOKEN is required when H1BOT_FEEDBACK_ENABLED is true in production',
    )
  }

  const version = readString(env.H1BOT_DOWNLOAD_VERSION, '0.0.0')

  return {
    tokenSecret,
    pairingSecret,
    accessTokenTtlSeconds: readPositiveInt(env.H1BOT_ACCESS_TOKEN_TTL_SECONDS, 60 * 60),
    sessionTtlSeconds: readPositiveInt(env.H1BOT_SESSION_TTL_SECONDS, 30 * 24 * 60 * 60),
    pairingCodeTtlSeconds: readPositiveInt(env.H1BOT_PAIRING_CODE_TTL_SECONDS, 10 * 60),
    deviceTokenTtlSeconds: readPositiveInt(env.H1BOT_DEVICE_TOKEN_TTL_SECONDS, 30 * 24 * 60 * 60),
    trustedProxyHops: readNonNegativeInt(env.H1BOT_TRUSTED_PROXY_HOPS, 0),
    payment: {
      provider: readString(env.H1BOT_PAYMENT_PROVIDER, 'fake'),
      webhookSecret,
      checkoutBaseUrl: readString(env.H1BOT_CHECKOUT_BASE_URL, 'https://billing.h1bot.local'),
      checkoutTtlSeconds: readPositiveInt(env.H1BOT_CHECKOUT_TTL_SECONDS, 30 * 60),
      razorpay:
        env.H1BOT_PAYMENT_PROVIDER?.trim() !== 'razorpay'
          ? null
          : {
              keyId: readString(env.H1BOT_RAZORPAY_KEY_ID, ''),
              keySecret: readString(env.H1BOT_RAZORPAY_KEY_SECRET, ''),
              monthlyPlanId: readString(env.H1BOT_RAZORPAY_MONTHLY_PLAN_ID, ''),
              yearlyPlanId: readString(env.H1BOT_RAZORPAY_YEARLY_PLAN_ID, ''),
              portalUrl: readString(env.H1BOT_RAZORPAY_PORTAL_URL, '') || null,
              apiBaseUrl: readString(env.H1BOT_RAZORPAY_API_BASE_URL, 'https://api.razorpay.com'),
            },
    },
    downloads: {
      baseUrl: readString(env.H1BOT_DOWNLOAD_BASE_URL, 'https://downloads.h1bot.local'),
      version,
      urlTtlSeconds: readPositiveInt(env.H1BOT_DOWNLOAD_URL_TTL_SECONDS, 15 * 60),
      secret: downloadSecret,
      windows: {
        file: readString(env.H1BOT_DOWNLOAD_WINDOWS_FILE, `h1bot-${version}-windows-x64.exe`),
        sha256: readSha256(env.H1BOT_DOWNLOAD_WINDOWS_SHA256),
      },
      macos: {
        file: readString(env.H1BOT_DOWNLOAD_MACOS_FILE, `h1bot-${version}-macos-arm64.dmg`),
        sha256: readSha256(env.H1BOT_DOWNLOAD_MACOS_SHA256),
      },
    },
    feedback: {
      enabled: feedbackEnabled,
      adminToken: feedbackAdminToken,
    },
  }
}
