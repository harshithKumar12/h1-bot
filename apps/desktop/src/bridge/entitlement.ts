import {
  canCreateBot as contractCanCreateBot,
  canStartTask as contractCanStartTask,
  type AccountId,
  type Entitlement,
  type EntitlementPort,
} from '@h1bot/contracts'
import type { LocalApiClient } from './http.js'

export interface PlanSnapshotView {
  readonly accountId: string | null
  readonly entitlement: Entitlement | null
  readonly account: { readonly email: string; readonly name: string } | null
  readonly devices: number
  readonly fetchedAt: number | null
  readonly online: boolean
  readonly stale: boolean
  readonly error: { readonly code: string; readonly message: string } | null
}

/**
 * `EntitlementPort` over the local server's cached plan.
 *
 * The renderer calls `canCreateBot` / `canStartTask` before starting new work
 * (A7). The server re-checks the same cached entitlement and is still the
 * authority; this is the early, friendly refusal.
 */
export class HttpEntitlementPort implements EntitlementPort {
  private readonly client: LocalApiClient
  private readonly now: () => number

  constructor(client: LocalApiClient, now: () => number) {
    this.client = client
    this.now = now
  }

  async snapshot(fresh = false): Promise<PlanSnapshotView> {
    return this.client.get<PlanSnapshotView>(`/api/entitlement${fresh ? '?fresh=1' : ''}`)
  }

  async get(_accountId: AccountId): Promise<Entitlement | null> {
    return (await this.snapshot(false)).entitlement
  }

  async refresh(_accountId: AccountId): Promise<Entitlement | null> {
    return (await this.snapshot(true)).entitlement
  }

  async canCreateBot(_accountId: AccountId): Promise<boolean> {
    const entitlement = (await this.snapshot(false)).entitlement
    return entitlement !== null && contractCanCreateBot(entitlement, this.now())
  }

  async canStartTask(_accountId: AccountId): Promise<boolean> {
    const entitlement = (await this.snapshot(false)).entitlement
    return entitlement !== null && contractCanStartTask(entitlement, this.now())
  }
}
