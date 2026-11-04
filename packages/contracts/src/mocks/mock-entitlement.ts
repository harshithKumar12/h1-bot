import type { EntitlementPort } from '../ports/entitlement-port.js'
import {
  canCreateBot as entitlementCanCreateBot,
  canStartTask as entitlementCanStartTask,
  type Entitlement,
} from '../entitlement/entitlement.js'

/** In-memory EntitlementPort double. Seed it, then query like production. */
export class InMemoryEntitlement implements EntitlementPort {
  private readonly byAccount = new Map<string, Entitlement>()
  private readonly now: () => number

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now())
  }

  seed(entitlement: Entitlement): void {
    this.byAccount.set(entitlement.accountId, entitlement)
  }

  async get(accountId: string): Promise<Entitlement | null> {
    return this.byAccount.get(accountId) ?? null
  }

  /** In-memory double cannot reach the control plane; returns the cached value. */
  async refresh(accountId: string): Promise<Entitlement | null> {
    return this.byAccount.get(accountId) ?? null
  }

  async canCreateBot(accountId: string): Promise<boolean> {
    const entitlement = this.byAccount.get(accountId)
    return entitlement ? entitlementCanCreateBot(entitlement, this.now()) : false
  }

  async canStartTask(accountId: string): Promise<boolean> {
    const entitlement = this.byAccount.get(accountId)
    return entitlement ? entitlementCanStartTask(entitlement, this.now()) : false
  }
}
