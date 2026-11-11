import type {
  CredentialBroker,
  CredentialLease,
  CredentialScope,
} from '../index.js'

const DEFAULT_TTL_MS = 5 * 60_000
const SCRUB = '[redacted]'

export interface InMemoryCredentialBrokerOptions {
  readonly secrets?: Readonly<Record<string, string>>
  readonly now?: () => number
  readonly defaultTtlMs?: number
}

/** Contract mock (HX16): leases expire, revoke, and scrubbing works. */
export class InMemoryCredentialBroker implements CredentialBroker {
  private readonly now: () => number
  private readonly defaultTtlMs: number
  private readonly values: Map<string, string>
  private readonly leases = new Map<string, CredentialLease>()
  private sequence = 0

  constructor(options: InMemoryCredentialBrokerOptions = {}) {
    this.now = options.now ?? Date.now
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS
    this.values = new Map(Object.entries(options.secrets ?? {}))
  }

  async lease(secretKey: string, scope: CredentialScope, ttlMs?: number): Promise<CredentialLease> {
    if (!this.values.has(secretKey)) throw new Error('secret_not_found')
    const at = this.now()
    const lease: CredentialLease = Object.freeze({
      leaseId: `lease_${(this.sequence += 1)}`,
      secretKey,
      scope,
      issuedAt: at,
      expiresAt: at + (ttlMs ?? this.defaultTtlMs),
    })
    this.leases.set(lease.leaseId, lease)
    return lease
  }

  async secret(leaseId: string): Promise<string> {
    const lease = this.leases.get(leaseId)
    if (!lease) throw new Error('lease_not_found')
    if (lease.revokedAt !== undefined) throw new Error('lease_revoked')
    if (lease.expiresAt <= this.now()) throw new Error('lease_expired')
    const value = this.values.get(lease.secretKey)
    if (value === undefined) throw new Error('secret_not_found')
    return value
  }

  async revoke(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId)
    if (!lease) return
    this.leases.set(leaseId, { ...lease, revokedAt: this.now() })
  }

  async revokeTask(taskId: string): Promise<number> {
    let count = 0
    for (const lease of this.leases.values()) {
      if (lease.scope.taskId !== taskId || lease.revokedAt !== undefined) continue
      this.leases.set(lease.leaseId, { ...lease, revokedAt: this.now() })
      count += 1
    }
    return count
  }

  async activeLeases(filter: { botId?: string; taskId?: string } = {}): Promise<readonly CredentialLease[]> {
    return [...this.leases.values()].filter(
      (lease) =>
        lease.revokedAt === undefined &&
        lease.expiresAt > this.now() &&
        (filter.botId === undefined || lease.scope.botId === filter.botId) &&
        (filter.taskId === undefined || lease.scope.taskId === filter.taskId),
    )
  }

  scrub(text: string): string {
    let output = text
    for (const value of this.values.values()) {
      if (value.length < 6) continue
      output = output.split(value).join(SCRUB)
    }
    return output.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/g, `$1 ${SCRUB}`)
  }
}
