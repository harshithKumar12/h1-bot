import type { AccountId } from '../types/ids.js'
import type { Entitlement } from '../entitlement/entitlement.js'

/**
 * EntitlementPort: the desktop's view of the signed entitlement (S2 issues it,
 * S7 caches and enforces it). Expiry blocks NEW bots/tasks only.
 */
export interface EntitlementPort {
  /** Last-known entitlement for an account (cached), or null if never fetched. */
  get(accountId: AccountId): Promise<Entitlement | null>
  /** Re-fetch from the control plane (S2) and update the cache. */
  refresh(accountId: AccountId): Promise<Entitlement | null>
  canCreateBot(accountId: AccountId): Promise<boolean>
  canStartTask(accountId: AccountId): Promise<boolean>
}
