import type { EntitlementStatus, Plan } from '@h1bot/contracts'

/**
 * Persistence port for the control plane. `PostgresStore` is the production
 * adapter; `MemoryStore` exists for tests and local runs.
 *
 * Two things live outside this port on purpose:
 * - password hashing (pure function, `security/password.ts`)
 * - plan limits (frozen contract, `PLAN_CATALOG`)
 */

export type Platform = 'windows' | 'macos' | 'linux'
export type BillingPlan = 'monthly' | 'yearly'
export type SubscriptionStatus = 'active' | 'cancelled' | 'expired'

export interface AccountRecord {
  readonly id: string
  /** Normalised (lower-cased, trimmed) email. */
  readonly email: string
  readonly passwordHash: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SessionRecord {
  readonly id: string
  readonly accountId: string
  readonly refreshTokenHash: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly revokedAt: number | null
}

export interface DeviceRecord {
  readonly id: string
  readonly accountId: string
  readonly name: string
  readonly platform: Platform | null
  readonly createdAt: number
  readonly lastSeenAt: number | null
  readonly revokedAt: number | null
}

/**
 * Persisted part of an entitlement. Limits and feature flags are derived from
 * `PLAN_CATALOG` at read time so a plan change cannot drift from the contract.
 */
export interface EntitlementRecord {
  readonly accountId: string
  readonly plan: Plan
  readonly status: EntitlementStatus
  /** Bots are a local (SQLite) concept; the server only mirrors a reported count. */
  readonly botsUsed: number
  readonly trialEndsAt: number | null
  readonly periodEndsAt: number | null
  readonly updatedAt: number
}

export interface SubscriptionRecord {
  readonly id: string
  readonly accountId: string
  readonly plan: BillingPlan
  readonly status: SubscriptionStatus
  readonly provider: string
  readonly providerSubscriptionId: string
  readonly currentPeriodEnd: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface WebhookEventInput {
  readonly provider: string
  readonly eventId: string
  readonly type: string
  readonly at: number
}

/** Everything a request needs inside one database transaction. */
export interface StoreTransaction {
  createAccount(record: AccountRecord): Promise<void>
  findAccountByEmail(email: string): Promise<AccountRecord | null>
  findAccountById(id: string): Promise<AccountRecord | null>

  createSession(record: SessionRecord): Promise<void>
  findSessionById(id: string): Promise<SessionRecord | null>
  revokeSession(id: string, revokedAt: number): Promise<void>

  createDevice(record: DeviceRecord): Promise<void>
  listDevices(accountId: string): Promise<DeviceRecord[]>
  findDevice(accountId: string, deviceId: string): Promise<DeviceRecord | null>
  findActiveDeviceByName(accountId: string, name: string): Promise<DeviceRecord | null>
  revokeDevice(accountId: string, deviceId: string, revokedAt: number): Promise<boolean>
  countActiveDevices(accountId: string): Promise<number>

  getEntitlement(accountId: string): Promise<EntitlementRecord | null>
  saveEntitlement(record: EntitlementRecord): Promise<void>

  upsertSubscription(record: SubscriptionRecord): Promise<void>
  findSubscription(accountId: string): Promise<SubscriptionRecord | null>
  findSubscriptionByProviderId(provider: string, providerSubscriptionId: string): Promise<SubscriptionRecord | null>

  /** Returns true when this is the first time the event id is seen. */
  claimWebhookEvent(input: WebhookEventInput): Promise<boolean>
}

export interface ApiStore extends StoreTransaction {
  transaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T>
}

/** Thrown by `createAccount` when the email already exists. */
export class DuplicateEmailError extends Error {
  constructor(email: string) {
    super(`An account already exists for ${email}`)
    this.name = 'DuplicateEmailError'
  }
}
