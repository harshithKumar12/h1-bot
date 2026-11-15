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
  /** Display name (`GET /account`); empty until the account fills it in. */
  readonly name: string
  readonly passwordHash: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Fields `PATCH /account` may change; omitted fields keep their value. */
export interface AccountProfilePatch {
  readonly name?: string
  readonly email?: string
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

/**
 * A pairing code is stored only as an HMAC hash. `usedAt` doubles as the
 * invalidation marker: a newer code marks older unused rows as used.
 */
export interface PairingCodeRecord {
  readonly id: string
  readonly accountId: string
  readonly codeHash: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly usedAt: number | null
}

/**
 * Approval-link relay records (A1, `apps/api/docs/APPROVAL-RELAY.md`). The relay
 * is a pipe, not an authority: it stores a redacted summary, a hashed link
 * secret and queued decisions the desktop still has to verify.
 */
export type ApprovalLinkStatus = 'pending' | 'approved' | 'rejected' | 'expired'

export interface ApprovalLinkRecord {
  readonly id: string
  readonly accountId: string
  readonly installId: string
  readonly requestId: string
  /** Paired device that registered the request; never inferred from the token. */
  readonly deviceId: string
  /** SHA-256 of the single-use link secret. The secret itself is never stored. */
  readonly tokenHash: string
  /** Opaque MAC minted by the desktop; only echoed back, never shown in email. */
  readonly capability: string
  /** Desktop's hash of the full arguments, echoed in the decision. */
  readonly argsHash: string
  readonly title: string
  readonly body: string
  readonly tool: string | null
  /** Redacted argument highlights only. */
  readonly keyArgs: Readonly<Record<string, string>> | null
  readonly riskSummary: string | null
  /** Address the link was mailed to, for the audit trail. */
  readonly recipient: string | null
  readonly status: ApprovalLinkStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt: number | null
  readonly decidedBy: string | null
}

/** A re-post of the same `(installId, requestId)`: rotate the secret, refresh the summary. */
export interface ApprovalLinkRefresh {
  readonly id: string
  readonly tokenHash: string
  readonly argsHash: string
  readonly title: string
  readonly body: string
  readonly tool: string | null
  readonly keyArgs: Readonly<Record<string, string>> | null
  readonly riskSummary: string | null
  readonly recipient: string | null
  readonly expiresAt: number
}

/** One queued decision, signed by the relay and collected by the desktop. */
export interface ApprovalDecisionRecord {
  readonly id: string
  readonly linkId: string
  readonly accountId: string
  readonly installId: string
  readonly requestId: string
  readonly envelope: Readonly<Record<string, unknown>>
  readonly nonce: string
  readonly createdAt: number
  readonly deliveredAt: number | null
}

/** Audit rows never carry a token, a capability or a message body. */
export interface ApprovalAuditRecord {
  readonly id: string
  readonly linkId: string | null
  readonly accountId: string
  readonly event: string
  readonly at: number
  readonly detail: Readonly<Record<string, unknown>> | null
}

export interface ApprovalEmailSettingsRecord {
  readonly accountId: string
  readonly address: string
  /** Only `email` ships; SMS is the same interface with the flag off. */
  readonly channel: 'email'
  readonly updatedAt: number
}

/** Everything a request needs inside one database transaction. */
export interface StoreTransaction {
  createAccount(record: AccountRecord): Promise<void>
  findAccountByEmail(email: string): Promise<AccountRecord | null>
  findAccountById(id: string): Promise<AccountRecord | null>
  /** Throws `AccountNotFoundError` when the row is gone; `DuplicateEmailError` on a taken email. */
  updateAccountProfile(id: string, patch: AccountProfilePatch, updatedAt: number): Promise<AccountRecord>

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

  /** Marks every unused code for the account as used, at `at`. */
  invalidatePairingCodes(accountId: string, at: number): Promise<void>
  createPairingCode(record: PairingCodeRecord): Promise<void>
  /**
   * Redeems a code with one conditional update: true only for a hash that is
   * unused and unexpired at `now`. Two callers cannot both receive true.
   */
  consumePairingCode(accountId: string, codeHash: string, now: number): Promise<boolean>
  /**
   * Redeems a code by hash alone and returns the consumed row, so the caller
   * learns which account the code belongs to. Used when the app — not a
   * signed-in browser — proves itself with the code.
   */
  consumePairingCodeAnyAccount(codeHash: string, now: number): Promise<PairingCodeRecord | null>

  /** Throws `DuplicateApprovalLinkError` when `(installId, requestId)` already exists. */
  createApprovalLink(record: ApprovalLinkRecord): Promise<void>
  findApprovalLinkById(id: string): Promise<ApprovalLinkRecord | null>
  findApprovalLinkByInstallRequest(installId: string, requestId: string): Promise<ApprovalLinkRecord | null>
  /**
   * Re-post: rotate the secret and refresh the summary, but only for a link
   * that is not decided. `null` means the row is already approved/rejected.
   */
  refreshApprovalLink(input: ApprovalLinkRefresh): Promise<ApprovalLinkRecord | null>
  /** False when this link already has a decision (the unique link id wins). */
  recordApprovalDecision(record: ApprovalDecisionRecord): Promise<boolean>
  /**
   * Conditional: true only when the link was still pending. `expired` is
   * written lazily by the decision endpoint, never on a read.
   */
  markApprovalLinkDecided(
    id: string,
    status: 'approved' | 'rejected' | 'expired',
    decidedAt: number,
    decidedBy: string,
  ): Promise<boolean>
  /** Undelivered decisions for one install, marked delivered in the same step. */
  claimApprovalDecisions(installId: string, accountId: string, at: number): Promise<ApprovalDecisionRecord[]>
  getApprovalEmailSettings(accountId: string): Promise<ApprovalEmailSettingsRecord | null>
  saveApprovalEmailSettings(record: ApprovalEmailSettingsRecord): Promise<void>
  appendApprovalAudit(record: ApprovalAuditRecord): Promise<void>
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

/** Thrown when a write targets an account id that does not exist. */
export class AccountNotFoundError extends Error {
  constructor(id: string) {
    super(`No account exists with id ${id}`)
    this.name = 'AccountNotFoundError'
  }
}

/** Thrown when `createApprovalLink` sees an existing `(installId, requestId)`. */
export class DuplicateApprovalLinkError extends Error {
  constructor(installId: string, requestId: string) {
    super(`An approval link already exists for ${installId}/${requestId}`)
    this.name = 'DuplicateApprovalLinkError'
  }
}
