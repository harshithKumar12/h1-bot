import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  canCreateBot as contractCanCreateBot,
  canStartTask as contractCanStartTask,
  isEntitlementExpired,
  type AccountId,
  type Entitlement,
  type EntitlementPort,
} from '@h1bot/contracts'
import { ControlPlaneClient, ControlPlaneError } from './control-plane.js'

/**
 * Cached entitlement checks against the control plane (A7, G11, D13).
 *
 * - The last good entitlement + account is written to a local cache file.
 * - `refresh` re-fetches and updates the cache; a failed refresh keeps the
 *   cached copy and marks the app offline instead of forgetting the plan.
 * - Expiry and the bot allowance are decided by the frozen contract helpers,
 *   against the fetched `Entitlement` (the same rules apps/api applies).
 * - History is never gated: only `checkCreateBot` and `checkStartTask` block.
 */
export interface PlanSnapshot {
  readonly accountId: string | null
  readonly entitlement: Entitlement | null
  readonly account: { readonly email: string; readonly name: string } | null
  readonly devices: number
  readonly fetchedAt: number | null
  readonly online: boolean
  readonly stale: boolean
  /** Why the last refresh failed, safe for the UI. */
  readonly error: { readonly code: string; readonly message: string } | null
}

export interface EntitlementCheck {
  readonly allowed: boolean
  readonly code: string | null
  readonly reason: string | null
  readonly entitlement: Entitlement | null
}

interface CacheFile {
  readonly version: 1
  readonly accountId: string
  readonly entitlement: Entitlement
  readonly account: { readonly email: string; readonly name: string } | null
  readonly devices: number
  readonly fetchedAt: number
}

export interface EntitlementServiceOptions {
  readonly accountId: string | null
  readonly client: ControlPlaneClient | null
  readonly cachePath: string
  readonly ttlMs?: number
  readonly offlineGraceMs?: number
  readonly now?: () => number
}

const DAY_MS = 24 * 60 * 60 * 1000

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function readCache(path: string): CacheFile | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<CacheFile>
    if (
      parsed.version !== 1 ||
      typeof parsed.accountId !== 'string' ||
      parsed.entitlement === undefined ||
      !isFiniteNumber(parsed.fetchedAt)
    ) {
      return null
    }
    return {
      version: 1,
      accountId: parsed.accountId,
      entitlement: parsed.entitlement,
      account:
        parsed.account !== null && typeof parsed.account === 'object' ? parsed.account : null,
      devices: Number.isInteger(parsed.devices) ? (parsed.devices as number) : 0,
      fetchedAt: parsed.fetchedAt,
    }
  } catch {
    return null
  }
}

export class EntitlementService implements EntitlementPort {
  private readonly configuredAccountId: string | null
  private client: ControlPlaneClient | null
  private readonly cachePath: string
  private readonly ttlMs: number
  private readonly offlineGraceMs: number
  private readonly now: () => number

  private cache: CacheFile | null
  private online = true
  private lastError: { code: string; message: string } | null = null
  private refreshing: Promise<Entitlement | null> | null = null
  /** Called when the control plane rejects the device credential (revoked). */
  private unauthorizedHandler: (() => void | Promise<void>) | null = null

  constructor(options: EntitlementServiceOptions) {
    this.configuredAccountId = options.accountId
    this.client = options.client
    this.cachePath = options.cachePath
    this.ttlMs = options.ttlMs ?? 60_000
    this.offlineGraceMs = options.offlineGraceMs ?? DAY_MS
    this.now = options.now ?? Date.now
    this.cache = readCache(this.cachePath)
  }

  get accountId(): string | null {
    return this.configuredAccountId ?? this.cache?.accountId ?? null
  }

  /** True once a credential-backed client is installed (i.e. this app is paired). */
  get hasClient(): boolean {
    return this.client !== null
  }

  /**
   * Swaps the control-plane client after pairing (a device credential becomes
   * available) or after a revocation (`null`). Boot constructs the service with
   * no client on purpose: the credential lives in the OS secret store.
   */
  setClient(client: ControlPlaneClient | null): void {
    this.client = client
  }

  /** Registers the revocation hook: the pairing service deletes the credential. */
  setUnauthorizedHandler(handler: (() => void | Promise<void>) | null): void {
    this.unauthorizedHandler = handler
  }

  /**
   * Forgets the cached plan and account. Used when the credential is deleted or
   * rejected, so a revoked computer cannot keep displaying a stale plan.
   */
  forgetAccount(): void {
    this.cache = null
    this.online = false
  }

  /** Cached copy only; never touches the network. */
  async get(accountId: AccountId): Promise<Entitlement | null> {
    if (this.cache === null) return null
    if (this.cache.accountId !== accountId && accountId !== this.accountId) return null
    return this.cache.entitlement
  }

  /** Re-fetch from the control plane. Returns null when the refresh failed. */
  async refresh(_accountId: AccountId = this.accountId ?? ''): Promise<Entitlement | null> {
    if (this.refreshing !== null) return this.refreshing
    this.refreshing = this.refreshInner().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  async canCreateBot(_accountId: AccountId, localBots?: number): Promise<boolean> {
    return (await this.checkCreateBot(localBots ?? 0)).allowed
  }

  async canStartTask(_accountId: AccountId): Promise<boolean> {
    return (await this.checkStartTask()).allowed
  }

  /** A7 + G11: expiry, allowance and freshness before a new bot is inserted. */
  async checkCreateBot(localBots: number): Promise<EntitlementCheck> {
    const entitlement = await this.freshEntitlement()
    if (entitlement === null) return this.unavailable()
    const used = Math.max(entitlement.botsUsed, localBots)
    const effective: Entitlement = { ...entitlement, botsUsed: used }
    if (isEntitlementExpired(effective, this.now())) {
      return {
        allowed: false,
        code: 'plan_expired',
        reason: 'Your plan has ended. Read your history or renew to create another bot.',
        entitlement: effective,
      }
    }
    if (!contractCanCreateBot(effective, this.now())) {
      return {
        allowed: false,
        code: 'bot_limit_reached',
        reason: `Your plan allows ${effective.botLimit} bots. Delete one or upgrade to add another.`,
        entitlement: effective,
      }
    }
    return { allowed: true, code: null, reason: null, entitlement: effective }
  }

  /** A7: expiry blocks a new task; running work and history stay untouched. */
  async checkStartTask(): Promise<EntitlementCheck> {
    const entitlement = await this.freshEntitlement()
    if (entitlement === null) return this.unavailable()
    if (!contractCanStartTask(entitlement, this.now())) {
      return {
        allowed: false,
        code: 'plan_expired',
        reason: 'Your plan has ended. Read your history or renew to start another task.',
        entitlement,
      }
    }
    return { allowed: true, code: null, reason: null, entitlement }
  }

  /** Bootstrap view. `fresh` re-fetches first (used on boot and by the UI). */
  async snapshot(options: { fresh?: boolean } = {}): Promise<PlanSnapshot> {
    if (options.fresh === true) await this.refresh()
    const now = this.now()
    const entitlement = this.cache?.entitlement ?? null
    const fetchedAt = this.cache?.fetchedAt ?? null
    const stale = fetchedAt === null || now - fetchedAt > this.ttlMs
    return {
      accountId: this.accountId,
      entitlement,
      account: this.cache?.account ?? null,
      devices: this.cache?.devices ?? 0,
      fetchedAt,
      online: this.online,
      stale,
      error: this.lastError,
    }
  }

  /** Connectivity for the UI banner: offline grace is measured from the last fetch. */
  connectivity(): { online: boolean; leaseExpiresAt: number | null } {
    if (this.online) return { online: true, leaseExpiresAt: null }
    const fetchedAt = this.cache?.fetchedAt ?? null
    return {
      online: false,
      leaseExpiresAt: fetchedAt === null ? null : fetchedAt + this.offlineGraceMs,
    }
  }

  private unavailable(): EntitlementCheck {
    return {
      allowed: false,
      code: this.lastError?.code ?? 'entitlement_unavailable',
      reason:
        this.lastError?.message ??
        'H1BOT could not verify your plan. Connect this computer to your account and try again.',
      entitlement: this.cache?.entitlement ?? null,
    }
  }

  private isFresh(): boolean {
    return this.cache !== null && this.now() - this.cache.fetchedAt <= this.ttlMs
  }

  /**
   * A fresh cache is used as-is. A stale cache is refreshed; if that fails the
   * cached plan still governs until the offline grace period ends.
   */
  private async freshEntitlement(): Promise<Entitlement | null> {
    if (this.isFresh()) return this.cache?.entitlement ?? null
    const refreshed = await this.refresh()
    if (refreshed === null) {
      const fetchedAt = this.cache?.fetchedAt ?? null
      if (fetchedAt === null) return null
      if (this.now() - fetchedAt > this.offlineGraceMs) return null
      return this.cache?.entitlement ?? null
    }
    return refreshed
  }

  private async refreshInner(): Promise<Entitlement | null> {
    if (this.client === null) {
      // Unpaired desktop: keep whatever was cached, but report honestly.
      this.online = false
      this.lastError = {
        code: 'control_plane_unconfigured',
        message: 'This computer is not connected to an account yet.',
      }
      return null
    }

    try {
      const [entitlement, account, devices] = await Promise.all([
        this.client.getEntitlement(),
        this.client.getAccount().catch(() => this.cache?.account ?? null),
        this.client.countDevices().catch(() => this.cache?.devices ?? 0),
      ])
      const expected = this.accountId
      if (expected !== null && entitlement.accountId !== expected) {
        throw new ControlPlaneError(
          'control_plane_account_mismatch',
          'The account service returned a different account.',
        )
      }
      this.cache = {
        version: 1,
        accountId: entitlement.accountId,
        entitlement,
        account,
        devices,
        fetchedAt: this.now(),
      }
      this.writeCache(this.cache)
      this.online = true
      this.lastError = null
      return entitlement
    } catch (error) {
      this.online = false
      if (error instanceof ControlPlaneError) {
        this.lastError = { code: error.code, message: error.message }
        // 401 means the credential is gone or the computer was revoked: delete
        // it and stop using it. Awaiting matters: a caller that reports state
        // straight after this must not still see the rejected credential.
        if (error.status === 401) await this.unauthorizedHandler?.()
      } else {
        this.lastError = {
          code: 'control_plane_error',
          message: 'The account service could not be read.',
        }
      }
      return null
    }
  }

  private writeCache(value: CacheFile): void {
    mkdirSync(dirname(this.cachePath), { recursive: true })
    const temporary = `${this.cachePath}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
    renameSync(temporary, this.cachePath)
  }
}
