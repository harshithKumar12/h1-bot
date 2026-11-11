import { randomUUID } from 'node:crypto'
import { FatalError } from '@h1bot/contracts'
import type {
  BotId,
  CredentialBroker as CredentialBrokerPort,
  CredentialLease,
  CredentialScope,
  TaskId,
} from '@h1bot/contracts'
import { REDACTION_PLACEHOLDER, Redactor } from '@h1bot/safety'
import { InMemoryLeaseStore } from './sqlite-store.js'
import type { LeaseRecord, LeaseStore } from './sqlite-store.js'

export type CredentialErrorCode =
  | 'lease_not_found'
  | 'lease_expired'
  | 'lease_revoked'
  | 'lease_scope_mismatch'
  | 'invalid_lease_request'
  | 'secret_not_found'
  | 'secret_unavailable'

/**
 * Typed refusal for every lease/secret decision. Messages never contain a
 * secret value, a key store error or the value's length.
 */
export class CredentialError extends FatalError {
  readonly credentialCode: CredentialErrorCode

  constructor(code: CredentialErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'CredentialError'
    this.credentialCode = code
  }
}

/** The injected secret reader. `InMemorySecretStore` satisfies it structurally. */
export interface SecretResolver {
  get(key: string): Promise<string | null>
}

export interface LeaseRequest {
  readonly secretKey: string
  readonly scope: CredentialScope
  readonly ttlMs?: number
}

/**
 * What `issue` returns: metadata plus an opaque handle. The handle can be used
 * in place of the lease id and never contains the secret value.
 */
export interface IssuedLease {
  readonly lease: CredentialLease
  readonly handle: string
}

export interface CredentialBrokerOptions {
  readonly store?: LeaseStore
  readonly secrets: SecretResolver
  readonly now?: () => number
  readonly defaultTtlMs?: number
  readonly redactor?: Redactor
}

const DEFAULT_TTL_MS = 15 * 60_000
/** Hard cap: a lease is never longer than one hour, whatever the caller asks. */
export const MAX_LEASE_TTL_MS = 60 * 60_000
const MAX_SCOPE_TEXT = 512

function requireText(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_SCOPE_TEXT) {
    throw new CredentialError('invalid_lease_request', message)
  }
  return value
}

function normalizeScope(raw: CredentialScope): CredentialScope {
  if (typeof raw !== 'object' || raw === null) {
    throw new CredentialError('invalid_lease_request', 'A lease needs a scope.')
  }
  const botId = requireText(raw.botId, 'A lease scope needs a bot id.')
  const taskId = requireText(raw.taskId, 'A lease scope needs a task id.')
  const tool = requireText(raw.tool, 'A lease scope needs a tool.')
  const purpose = typeof raw.purpose === 'string' ? raw.purpose : ''
  const hosts: string[] = []
  if (raw.hosts !== undefined) {
    if (!Array.isArray(raw.hosts)) {
      throw new CredentialError('invalid_lease_request', 'Lease hosts must be a list.')
    }
    for (const host of raw.hosts) {
      const clean = typeof host === 'string' ? host.trim().toLowerCase() : ''
      if (clean === '') throw new CredentialError('invalid_lease_request', 'A lease host must not be empty.')
      if (!hosts.includes(clean)) hosts.push(clean)
    }
  }
  return Object.freeze({
    botId,
    taskId,
    tool,
    purpose,
    ...(hosts.length === 0 ? {} : { hosts: Object.freeze(hosts) }),
  })
}

/**
 * Short-lived, scoped credential leases (HX16). The secret value is resolved
 * through the injected resolver, kept in memory only for scrubbing, and never
 * written to a lease record, a log line or an error message.
 */
export class CredentialBroker implements CredentialBrokerPort {
  private readonly store: LeaseStore
  private readonly secrets: SecretResolver
  private readonly now: () => number
  private readonly defaultTtlMs: number
  private readonly redactor: Redactor
  private readonly handles = new Map<string, string>()
  private readonly values = new Map<string, string>()

  constructor(options: CredentialBrokerOptions) {
    this.store = options.store ?? new InMemoryLeaseStore()
    this.secrets = options.secrets
    this.now = options.now ?? Date.now
    this.defaultTtlMs = Math.min(
      Math.max(1, Math.trunc(options.defaultTtlMs ?? DEFAULT_TTL_MS)),
      MAX_LEASE_TTL_MS,
    )
    this.redactor = options.redactor ?? new Redactor({ minRegisteredLength: 4 })
  }

  async issue(request: LeaseRequest): Promise<IssuedLease> {
    const issuedAt = this.now()
    const secretKey = requireText(request.secretKey, 'A lease needs a secret name.')
    const scope = normalizeScope(request.scope)
    const ttlMs = this.clampTtl(request.ttlMs)
    const value = await this.resolveSecret(secretKey)
    this.redactor.registerSecret(secretKey, value)

    const leaseId = `lease_${randomUUID()}`
    this.values.set(leaseId, value)
    const lease: CredentialLease = Object.freeze({
      leaseId,
      secretKey,
      scope,
      issuedAt,
      expiresAt: issuedAt + ttlMs,
    })
    await this.store.save(lease)
    const handle = `handle_${randomUUID()}`
    this.handles.set(handle, leaseId)
    return Object.freeze({ lease, handle })
  }

  /** Contract adapter: metadata only, identical to `issue(...).lease`. */
  async lease(secretKey: string, scope: CredentialScope, ttlMs?: number): Promise<CredentialLease> {
    const issued = await this.issue({ secretKey, scope, ...(ttlMs === undefined ? {} : { ttlMs }) })
    return issued.lease
  }

  async redeem(leaseId: string, taskId: TaskId, botId: BotId, tool: string): Promise<string> {
    const record = await this.requireLease(leaseId)
    this.assertLive(record)
    const scope = record.scope
    if (scope.taskId !== taskId || scope.botId !== botId || scope.tool !== tool) {
      // A refusal never revokes: a mis-scoped caller must not close the lease.
      throw new CredentialError(
        'lease_scope_mismatch',
        'That credential lease was issued for a different task, bot or tool.',
      )
    }
    return this.resolveForLease(record)
  }

  /** Contract adapter: live check without the task/bot/tool assertion. */
  async secret(leaseId: string): Promise<string> {
    const record = await this.requireLease(leaseId)
    this.assertLive(record)
    return this.resolveForLease(record)
  }

  async revoke(leaseId: string): Promise<void> {
    const record = await this.findLease(leaseId)
    if (record === null || record.revokedAt !== undefined) return
    await this.store.save(Object.freeze({ ...record, revokedAt: this.now() }))
  }

  async revokeTask(taskId: TaskId): Promise<number> {
    return this.revokeAll(taskId)
  }

  /** Revoke every live lease of a task (cancel or task end). */
  async revokeAll(taskId: TaskId): Promise<number> {
    const records = await this.store.list({ taskId })
    let revoked = 0
    for (const record of records) {
      if (record.revokedAt !== undefined) continue
      await this.store.save(Object.freeze({ ...record, revokedAt: this.now() }))
      revoked += 1
    }
    return revoked
  }

  async activeLeases(
    filter: { readonly botId?: BotId; readonly taskId?: TaskId } = {},
  ): Promise<readonly CredentialLease[]> {
    const at = this.now()
    const records = await this.store.list(filter)
    return records.filter(
      (record) => record.revokedAt === undefined && record.expiresAt > at,
    )
  }

  /** Replace known lease values, then pattern-redact bearer-looking strings. */
  scrub(text: string): string {
    if (typeof text !== 'string' || text.length === 0) return text
    let output = text
    const values = [...this.values.values()].toSorted((a, b) => b.length - a.length)
    for (const value of values) {
      if (value === '' || value === REDACTION_PLACEHOLDER) continue
      if (output.includes(value)) output = output.split(value).join(REDACTION_PLACEHOLDER)
    }
    return this.redactor.redactText(output)
  }

  /** Non-mutating recursive scrub for tool output and model context payloads. */
  scrubDeep(value: unknown): unknown {
    return this.scrubValue(value, 0, new Set<object>())
  }

  private scrubValue(value: unknown, depth: number, seen: Set<object>): unknown {
    if (depth > 12) return '[truncated]'
    if (typeof value === 'string') return this.scrub(value)
    if (value === null || value === undefined) return value
    const kind = typeof value
    if (kind === 'number' || kind === 'boolean' || kind === 'bigint') return value
    if (kind === 'function' || kind === 'symbol') return `[${kind}]`
    const object = value as object
    if (seen.has(object)) return '[circular]'
    if (object instanceof Date) return object.toISOString()
    if (object instanceof Uint8Array) return `[bytes:${object.byteLength}]`
    if (object instanceof Error) {
      return { name: object.name, message: this.scrub(object.message) }
    }
    seen.add(object)
    try {
      if (Array.isArray(object)) {
        return object.map((item) => this.scrubValue(item, depth + 1, seen))
      }
      if (object instanceof Map) {
        const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
        for (const [key, item] of object.entries()) {
          Object.defineProperty(out, String(key), {
            value: this.scrubValue(item, depth + 1, seen),
            enumerable: true,
            configurable: true,
            writable: true,
          })
        }
        return out
      }
      if (object instanceof Set) {
        return [...object].map((item) => this.scrubValue(item, depth + 1, seen))
      }
      const source = object as Record<string, unknown>
      const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
      for (const key of Object.keys(source)) {
        Object.defineProperty(out, key, {
          value: this.scrubValue(source[key], depth + 1, seen),
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
      return out
    } finally {
      seen.delete(object)
    }
  }

  private clampTtl(requested: number | undefined): number {
    if (requested === undefined) return this.defaultTtlMs
    if (typeof requested !== 'number' || !Number.isFinite(requested)) {
      throw new CredentialError('invalid_lease_request', 'A lease TTL must be a finite number of milliseconds.')
    }
    return Math.min(Math.max(Math.trunc(requested), 1), MAX_LEASE_TTL_MS)
  }

  private async findLease(leaseId: string): Promise<LeaseRecord | null> {
    if (typeof leaseId !== 'string' || leaseId === '') return null
    const id = this.handles.get(leaseId) ?? leaseId
    return this.store.get(id)
  }

  private async requireLease(leaseId: string): Promise<LeaseRecord> {
    const record = await this.findLease(leaseId)
    if (record === null) {
      throw new CredentialError('lease_not_found', 'That credential lease does not exist.')
    }
    return record
  }

  private assertLive(record: LeaseRecord): void {
    if (record.revokedAt !== undefined) {
      throw new CredentialError('lease_revoked', 'That credential lease was revoked.')
    }
    if (record.expiresAt <= this.now()) {
      throw new CredentialError('lease_expired', 'That credential lease has expired.')
    }
  }

  private async resolveSecret(secretKey: string): Promise<string> {
    let value: string | null
    try {
      value = await this.secrets.get(secretKey)
    } catch {
      throw new CredentialError('secret_unavailable', 'The secret store could not read that credential.')
    }
    if (value === null || value === '') {
      throw new CredentialError('secret_not_found', 'No credential is stored under that name.')
    }
    return value
  }

  /** Redeem path: remember the value so later scrubbing stays exact. */
  private async resolveForLease(record: LeaseRecord): Promise<string> {
    const value = await this.resolveSecret(record.secretKey)
    this.values.set(record.leaseId, value)
    this.redactor.registerSecret(record.secretKey, value)
    return value
  }
}
