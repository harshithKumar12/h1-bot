import {
  PLAN_CATALOG,
  canCreateBot as contractCanCreateBot,
  canStartTask as contractCanStartTask,
  isEntitlementExpired,
  type Entitlement,
  type EntitlementStatus,
  type Plan,
} from '@h1bot/contracts'
import type { EntitlementRecord } from '../ports/store.js'

/**
 * Plan rules (A6/A7). Limits come from the frozen contract catalog:
 * trial 10 days, Free 2 bots, Monthly 299/10, Yearly 2599/50.
 * Expiry blocks new bots and tasks; history stays readable because we never
 * delete or hide records, we only report a non-actionable status.
 */

export const TRIAL_DAYS = PLAN_CATALOG.trial.trialDays ?? 10
const DAY_MS = 24 * 60 * 60 * 1000

export function trialEntitlement(accountId: string, now: number): EntitlementRecord {
  return {
    accountId,
    plan: 'trial',
    status: 'trial',
    botsUsed: 0,
    trialEndsAt: now + TRIAL_DAYS * DAY_MS,
    periodEndsAt: null,
    updatedAt: now,
  }
}

/** Stored status with the clock applied. */
export function effectiveStatus(record: EntitlementRecord, now: number): EntitlementStatus {
  if (record.status === 'cancelled') return 'cancelled'
  if (record.status === 'expired') return 'expired'
  if (record.status === 'trial' && record.trialEndsAt !== null && record.trialEndsAt <= now) {
    return 'expired'
  }
  if (record.status === 'active' && record.periodEndsAt !== null && record.periodEndsAt <= now) {
    return 'expired'
  }
  return record.status
}

export function planLimits(plan: Plan): { botLimit: number; deviceLimit: number; automation: boolean; integrations: boolean } {
  const definition = PLAN_CATALOG[plan]
  return {
    botLimit: definition.botLimit,
    deviceLimit: definition.deviceLimit,
    automation: definition.automation,
    integrations: definition.integrations,
  }
}

/**
 * Builds the wire entitlement returned by `GET /entitlement`.
 *
 * DECISIONS (1): when the 10-day trial has lapsed the account falls back to
 * Free (2 bots) with nothing owed — the plan reads `free`/`active`, the trial
 * dates are dropped, and `botsUsed` still reports the Local bots so the desktop
 * can mark the extras read-only. Paid plans keep their own lapse semantics
 * (`expired` blocks new bots and tasks but never deletes history).
 */
export function toEntitlement(record: EntitlementRecord, now: number): Entitlement {
  const lapsedTrial =
    record.status === 'trial' && record.trialEndsAt !== null && record.trialEndsAt <= now
  const effectivePlan: Plan = lapsedTrial ? 'free' : record.plan
  const limits = planLimits(effectivePlan)
  return {
    accountId: record.accountId,
    plan: effectivePlan,
    status: lapsedTrial ? 'active' : effectiveStatus(record, now),
    botLimit: limits.botLimit,
    botsUsed: record.botsUsed,
    deviceLimit: limits.deviceLimit,
    trialEndsAt: lapsedTrial ? null : record.trialEndsAt,
    periodEndsAt: lapsedTrial ? null : record.periodEndsAt,
    features: {
      automation: limits.automation,
      integrations: limits.integrations,
    },
    updatedAt: record.updatedAt,
  }
}

export function isExpired(entitlement: Entitlement, now: number): boolean {
  return isEntitlementExpired(entitlement, now)
}

/** Expiry or the bot allowance blocks NEW bots. Existing bots keep running. */
export function canCreateBot(entitlement: Entitlement, now: number): boolean {
  return contractCanCreateBot(entitlement, now)
}

/** Expiry blocks NEW tasks. Running work may finish and history stays readable. */
export function canStartTask(entitlement: Entitlement, now: number): boolean {
  return contractCanStartTask(entitlement, now)
}
