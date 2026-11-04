import type { AccountId } from '../types/ids.js'

/**
 * Plans and limits. Authoritative values come from docs/PRD.md +
 * docs/ARCHITECTURE.md §3 (10-day trial, Free 2 bots, Monthly 299/10,
 * Yearly 2599/50). NOTE: docs/design.md still carries older "7 days / 10 bots"
 * marketing copy — S1 must reconcile the copied strings, not these limits.
 */
export const PLANS = ['trial', 'free', 'monthly', 'yearly'] as const
export type Plan = (typeof PLANS)[number]

export type Currency = 'INR'

export interface PlanPrice {
  readonly amount: number
  readonly currency: Currency
  readonly period: 'month' | 'year'
}

export interface PlanDefinition {
  readonly plan: Plan
  /** Trial length in days, when applicable. */
  readonly trialDays?: number
  /** Maximum concurrently-registered bots. */
  readonly botLimit: number
  /** Maximum paired devices. */
  readonly deviceLimit: number
  readonly price?: PlanPrice
  readonly automation: boolean
  readonly integrations: boolean
}

export const PLAN_CATALOG: Readonly<Record<Plan, PlanDefinition>> = Object.freeze({
  trial: { plan: 'trial', trialDays: 10, botLimit: 2, deviceLimit: 2, automation: false, integrations: false },
  free: { plan: 'free', botLimit: 2, deviceLimit: 2, automation: false, integrations: false },
  monthly: {
    plan: 'monthly',
    botLimit: 10,
    deviceLimit: 3,
    price: { amount: 299, currency: 'INR', period: 'month' },
    automation: true,
    integrations: true,
  },
  yearly: {
    plan: 'yearly',
    botLimit: 50,
    deviceLimit: 5,
    price: { amount: 2599, currency: 'INR', period: 'year' },
    automation: true,
    integrations: true,
  },
})

export type EntitlementStatus = 'trial' | 'active' | 'expired' | 'cancelled'

/** The signed entitlement the desktop caches and checks before acting. */
export interface Entitlement {
  readonly accountId: AccountId
  readonly plan: Plan
  readonly status: EntitlementStatus
  readonly botLimit: number
  readonly botsUsed: number
  readonly deviceLimit: number
  readonly trialEndsAt: number | null
  readonly periodEndsAt: number | null
  readonly features: {
    readonly automation: boolean
    readonly integrations: boolean
  }
  readonly updatedAt: number
}

export function isEntitlementExpired(entitlement: Entitlement, now: number = Date.now()): boolean {
  if (entitlement.status === 'expired' || entitlement.status === 'cancelled') return true
  const end = entitlement.periodEndsAt ?? entitlement.trialEndsAt
  return end !== null && end <= now
}

/** Expiry blocks NEW bots; existing bots and history stay readable. */
export function canCreateBot(entitlement: Entitlement, now: number = Date.now()): boolean {
  return !isEntitlementExpired(entitlement, now) && entitlement.botsUsed < entitlement.botLimit
}

/** Expiry blocks NEW tasks; running work may finish. */
export function canStartTask(entitlement: Entitlement, now: number = Date.now()): boolean {
  return !isEntitlementExpired(entitlement, now)
}
