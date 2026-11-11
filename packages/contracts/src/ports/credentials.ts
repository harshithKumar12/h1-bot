import type { BotId, TaskId } from '../types/ids.js'

/**
 * What a credential lease may be used for (HX16). The broker hands the secret
 * to the harness in-process only; it is never written to events, logs, the
 * database or the model context. Every lease is short-lived and revocable.
 */
export interface CredentialScope {
  readonly botId: BotId
  readonly taskId: TaskId
  readonly tool: string
  readonly purpose: string
  /** Hosts the lease may be presented to. Empty means "no network use". */
  readonly hosts?: readonly string[]
}

export interface CredentialLease {
  readonly leaseId: string
  readonly secretKey: string
  readonly scope: CredentialScope
  readonly issuedAt: number
  readonly expiresAt: number
  readonly revokedAt?: number
}

export interface CredentialBroker {
  lease(secretKey: string, scope: CredentialScope, ttlMs?: number): Promise<CredentialLease>
  /** Resolve a live lease to its secret. Throws when expired or revoked. */
  secret(leaseId: string): Promise<string>
  revoke(leaseId: string): Promise<void>
  /** Revoke every lease belonging to a task (cancel/finish). */
  revokeTask(taskId: TaskId): Promise<number>
  activeLeases(filter?: { botId?: BotId; taskId?: TaskId }): Promise<readonly CredentialLease[]>
  /** Remove known secrets and bearer-looking strings from arbitrary text. */
  scrub(text: string): string
}
