/**
 * @h1bot/api — control plane (owner: S2).
 *
 * Accounts, device pairing, entitlements, logout, billing webhook and download
 * links on Postgres, implementing the frozen OpenAPI in @h1bot/contracts.
 */
export { createApi, type Api, type ApiDeps } from './app.js'
export {
  loadConfig,
  type ApiConfig,
  type DownloadArtifactConfig,
  type DownloadsConfig,
  type PaymentConfig,
} from './config.js'
export { MemoryStore } from './adapters/memory-store.js'
export { PostgresStore } from './adapters/postgres/pg-store.js'
export {
  loadMigrations,
  migrationChecksum,
  planMigrations,
  runMigrations,
  type AppliedMigration,
  type MigrationFile,
  type SqlClient,
} from './adapters/postgres/migrate.js'
export { FakePaymentProvider, type FakePaymentProviderOptions } from './adapters/payment/fake-provider.js'
export { createPaymentProvider } from './adapters/payment/index.js'
export {
  InvalidProviderEventError,
  type PaymentProviderPort,
  type ProviderEvent,
  type SignatureInput,
} from './ports/payment-provider.js'
export {
  AccountNotFoundError,
  DuplicateEmailError,
  type AccountProfilePatch,
  type AccountRecord,
  type ApiStore,
  type BillingPlan,
  type DeviceRecord,
  type EntitlementRecord,
  type PairingCodeRecord,
  type Platform,
  type SessionRecord,
  type StoreTransaction,
  type SubscriptionRecord,
} from './ports/store.js'
export {
  TRIAL_DAYS,
  canCreateBot,
  canStartTask,
  effectiveStatus,
  isExpired,
  planLimits,
  toEntitlement,
  trialEntitlement,
} from './domain/entitlement.js'
export {
  buildDownloadLinks,
  signDownload,
  verifyDownloadSignature,
  type DownloadLink,
  type DownloadLinks,
} from './domain/downloads.js'
export { hashPassword, verifyPassword } from './security/password.js'
export { TokenService, type AccessTokenPayload } from './security/tokens.js'
export {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  generatePairingCode,
  hashPairingCode,
  normalizePairingCode,
} from './security/pairing.js'
export type { AuthContext, AuthSessionResponse } from './services/auth.js'
export type { DeviceResponse } from './services/device.js'
export type { BillingWebhookResult } from './services/billing.js'
