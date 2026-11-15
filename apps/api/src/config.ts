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

/** Email adapter used to mail an approval link. */
export interface ApprovalEmailConfig {
  /** Adapter name (see `adapters/email`). `fake` keeps a test outbox. */
  readonly provider: string
  readonly fromAddress: string
  readonly apiBaseUrl: string
  /** Provider API key; never logged, never returned. */
  readonly apiKey: string
  readonly timeoutMs: number
}

export interface ApprovalLinkConfig {
  /** `H1BOT_FEATURE_APPROVAL_LINK_RELAY`; default off, and the routes are absent. */
  readonly enabled: boolean
  /** How long the emailed link stays usable. */
  readonly linkTtlSeconds: number
  /** Lifetime of one CSRF token for the decision POST. */
  readonly csrfTtlSeconds: number
  /** Public website origin; the link is `${webBaseUrl}/#/approval/${id}?token=…`. */
  readonly webBaseUrl: string
  /** Ed25519 private key (PEM or base64 DER) that signs queued decisions. */
  readonly signingKey: string | null
  /** HMAC key for CSRF tokens; falls back to the token secret. */
  readonly csrfSecret: string
  readonly email: ApprovalEmailConfig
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
  readonly approvalLinks: ApprovalLinkConfig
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

/** Feature flags are off unless the value is exactly one of the on spellings. */
function readFlag(value: string | undefined): boolean {
  const trimmed = value?.trim().toLowerCase()
  return trimmed === '1' || trimmed === 'true' || trimmed === 'on' || trimmed === 'yes'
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

  if (tokenSecret === '') throw new Error('H1BOT_TOKEN_SECRET is required in production')
  if (pairingSecret === '') throw new Error('H1BOT_PAIRING_SECRET is required in production')
  if (webhookSecret === '') throw new Error('H1BOT_WEBHOOK_SECRET is required in production')
  if (downloadSecret === '') throw new Error('H1BOT_DOWNLOAD_SECRET is required in production')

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
    approvalLinks: {
      enabled: readFlag(env.H1BOT_FEATURE_APPROVAL_LINK_RELAY),
      linkTtlSeconds: readPositiveInt(env.H1BOT_APPROVAL_LINK_TTL_SECONDS, 24 * 60 * 60),
      csrfTtlSeconds: readPositiveInt(env.H1BOT_APPROVAL_CSRF_TTL_SECONDS, 15 * 60),
      webBaseUrl: readString(env.H1BOT_WEB_BASE_URL, 'https://h1bot.app').replace(/\/+$/, ''),
      signingKey: readString(env.H1BOT_APPROVAL_RELAY_SIGNING_KEY, '') || null,
      csrfSecret:
        readString(env.H1BOT_APPROVAL_CSRF_SECRET, '') || tokenSecret,
      email: {
        provider: readString(env.H1BOT_EMAIL_PROVIDER, 'fake'),
        fromAddress: readString(env.H1BOT_EMAIL_FROM, 'approvals@h1bot.local'),
        apiBaseUrl: readString(env.H1BOT_EMAIL_API_BASE_URL, ''),
        apiKey: readString(env.H1BOT_EMAIL_API_KEY, ''),
        timeoutMs: readPositiveInt(env.H1BOT_EMAIL_TIMEOUT_MS, 10_000),
      },
    },
  }
}
