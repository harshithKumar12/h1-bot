import {
  AccountNotFoundError,
  DuplicateEmailError,
  type AccountProfilePatch,
  type AccountRecord,
  type ApiStore,
  type DeviceRecord,
  type EntitlementRecord,
  type PairingCodeRecord,
  type SessionRecord,
  type StoreTransaction,
  type SubscriptionRecord,
  type WebhookEventInput,
} from '../ports/store.js'

function restoreMap<K, V>(target: Map<K, V>, saved: Map<K, V>): void {
  target.clear()
  for (const [key, value] of saved) target.set(key, value)
}

function restoreSet<T>(target: Set<T>, saved: Set<T>): void {
  target.clear()
  for (const value of saved) target.add(value)
}

/**
 * In-memory implementation of the store port. Used by tests and by local runs
 * without Postgres; it follows the same rules as `PostgresStore` (that is what
 * `test/store-contract.test.ts` checks).
 */
export class MemoryStore implements ApiStore {
  private readonly accounts = new Map<string, AccountRecord>()
  private readonly accountIdByEmail = new Map<string, string>()
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly devices = new Map<string, DeviceRecord>()
  private readonly entitlements = new Map<string, EntitlementRecord>()
  private readonly subscriptions = new Map<string, SubscriptionRecord>()
  private readonly webhookEvents = new Set<string>()
  private readonly pairingCodes = new Map<string, PairingCodeRecord>()

  async transaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    // Snapshot every collection so a thrown error discards partial writes, like
    // Postgres does. This is a single-process test double, not a concurrency
    // model; `test/postgres-store.test.ts` exercises the real transaction.
    const state = {
      accounts: new Map(this.accounts),
      accountIdByEmail: new Map(this.accountIdByEmail),
      sessions: new Map(this.sessions),
      devices: new Map(this.devices),
      entitlements: new Map(this.entitlements),
      subscriptions: new Map(this.subscriptions),
      webhookEvents: new Set(this.webhookEvents),
      pairingCodes: new Map(this.pairingCodes),
    }

    try {
      return await fn(this)
    } catch (error) {
      restoreMap(this.accounts, state.accounts)
      restoreMap(this.accountIdByEmail, state.accountIdByEmail)
      restoreMap(this.sessions, state.sessions)
      restoreMap(this.devices, state.devices)
      restoreMap(this.entitlements, state.entitlements)
      restoreMap(this.subscriptions, state.subscriptions)
      restoreSet(this.webhookEvents, state.webhookEvents)
      restoreMap(this.pairingCodes, state.pairingCodes)
      throw error
    }
  }

  async createAccount(record: AccountRecord): Promise<void> {
    if (this.accountIdByEmail.has(record.email)) throw new DuplicateEmailError(record.email)
    this.accounts.set(record.id, record)
    this.accountIdByEmail.set(record.email, record.id)
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const id = this.accountIdByEmail.get(email)
    return id === undefined ? null : (this.accounts.get(id) ?? null)
  }

  async findAccountById(id: string): Promise<AccountRecord | null> {
    return this.accounts.get(id) ?? null
  }

  async updateAccountProfile(id: string, patch: AccountProfilePatch, updatedAt: number): Promise<AccountRecord> {
    const current = this.accounts.get(id)
    if (current === undefined) throw new AccountNotFoundError(id)

    const email = patch.email ?? current.email
    if (email !== current.email) {
      if (this.accountIdByEmail.has(email)) throw new DuplicateEmailError(email)
      this.accountIdByEmail.delete(current.email)
      this.accountIdByEmail.set(email, id)
    }

    const updated: AccountRecord = {
      ...current,
      email,
      name: patch.name ?? current.name,
      updatedAt,
    }
    this.accounts.set(id, updated)
    return updated
  }

  async createSession(record: SessionRecord): Promise<void> {
    this.sessions.set(record.id, record)
  }

  async findSessionById(id: string): Promise<SessionRecord | null> {
    return this.sessions.get(id) ?? null
  }

  async revokeSession(id: string, revokedAt: number): Promise<void> {
    const session = this.sessions.get(id)
    if (session !== undefined && session.revokedAt === null) {
      this.sessions.set(id, { ...session, revokedAt })
    }
  }

  async createDevice(record: DeviceRecord): Promise<void> {
    this.devices.set(record.id, record)
  }

  async listDevices(accountId: string): Promise<DeviceRecord[]> {
    return [...this.devices.values()]
      .filter((device) => device.accountId === accountId && device.revokedAt === null)
      .toSorted((a, b) => b.createdAt - a.createdAt)
  }

  async findDevice(accountId: string, deviceId: string): Promise<DeviceRecord | null> {
    const device = this.devices.get(deviceId)
    return device !== undefined && device.accountId === accountId ? device : null
  }

  async findActiveDeviceByName(accountId: string, name: string): Promise<DeviceRecord | null> {
    const wanted = name.trim().toLowerCase()
    for (const device of this.devices.values()) {
      if (device.accountId === accountId && device.revokedAt === null && device.name.trim().toLowerCase() === wanted) {
        return device
      }
    }
    return null
  }

  async revokeDevice(accountId: string, deviceId: string, revokedAt: number): Promise<boolean> {
    const device = this.devices.get(deviceId)
    if (device === undefined || device.accountId !== accountId || device.revokedAt !== null) return false
    this.devices.set(deviceId, { ...device, revokedAt })
    return true
  }

  async countActiveDevices(accountId: string): Promise<number> {
    let count = 0
    for (const device of this.devices.values()) {
      if (device.accountId === accountId && device.revokedAt === null) count += 1
    }
    return count
  }

  async getEntitlement(accountId: string): Promise<EntitlementRecord | null> {
    return this.entitlements.get(accountId) ?? null
  }

  async saveEntitlement(record: EntitlementRecord): Promise<void> {
    this.entitlements.set(record.accountId, record)
  }

  async upsertSubscription(record: SubscriptionRecord): Promise<void> {
    this.subscriptions.set(record.id, record)
  }

  async findSubscription(accountId: string): Promise<SubscriptionRecord | null> {
    let latest: SubscriptionRecord | null = null
    for (const subscription of this.subscriptions.values()) {
      if (subscription.accountId !== accountId) continue
      if (latest === null || subscription.updatedAt > latest.updatedAt) latest = subscription
    }
    return latest
  }

  async findSubscriptionByProviderId(provider: string, providerSubscriptionId: string): Promise<SubscriptionRecord | null> {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.provider === provider && subscription.providerSubscriptionId === providerSubscriptionId) {
        return subscription
      }
    }
    return null
  }

  async claimWebhookEvent(input: WebhookEventInput): Promise<boolean> {
    const key = `${input.provider}\u0000${input.eventId}`
    if (this.webhookEvents.has(key)) return false
    this.webhookEvents.add(key)
    return true
  }

  async invalidatePairingCodes(accountId: string, at: number): Promise<void> {
    for (const [id, record] of this.pairingCodes) {
      if (record.accountId === accountId && record.usedAt === null) {
        this.pairingCodes.set(id, { ...record, usedAt: at })
      }
    }
  }

  async createPairingCode(record: PairingCodeRecord): Promise<void> {
    this.pairingCodes.set(record.id, record)
  }

  async consumePairingCode(accountId: string, codeHash: string, now: number): Promise<boolean> {
    for (const [id, record] of this.pairingCodes) {
      if (record.accountId !== accountId || record.codeHash !== codeHash) continue
      if (record.usedAt !== null || record.expiresAt <= now) return false
      this.pairingCodes.set(id, { ...record, usedAt: now })
      return true
    }
    return false
  }

  async consumePairingCodeAnyAccount(codeHash: string, now: number): Promise<PairingCodeRecord | null> {
    for (const [id, record] of this.pairingCodes) {
      if (record.codeHash !== codeHash) continue
      if (record.usedAt !== null || record.expiresAt <= now) return null
      const consumed: PairingCodeRecord = { ...record, usedAt: now }
      this.pairingCodes.set(id, consumed)
      return consumed
    }
    return null
  }
}
