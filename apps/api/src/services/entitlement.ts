import type { Entitlement } from '@h1bot/contracts'
import { toEntitlement } from '../domain/entitlement.js'
import { notFound } from '../http/errors.js'
import type { ApiStore } from '../ports/store.js'

/** `GET /entitlement` — plan, limits, trial end and expiry state (A3, A6, A7). */
export async function readEntitlement(store: ApiStore, accountId: string, now: number): Promise<Entitlement> {
  const record = await store.getEntitlement(accountId)
  if (record === null) throw notFound('entitlement_not_found', 'No entitlement exists for this account.')
  return toEntitlement(record, now)
}
