import { PLAN_CATALOG, type Entitlement } from '@h1bot/contracts'
import type { BotRecord, Connectivity } from '../data/types'
import { daysLeft, formatDateTime } from './format'

export type BannerTone = 'info' | 'warning' | 'danger'

export interface BannerModel {
  readonly id: 'trial-ending' | 'trial-ended' | 'free-limit' | 'offline-grace' | 'lease-expired'
  readonly tone: BannerTone
  readonly title: string
  readonly body?: string
  readonly actionLabel?: string
}

/** The thread banner only appears in the last three days of a trial, or on expiry. */
export const TRIAL_WARNING_DAYS = 3

/**
 * The post-trial fallback agreed in docs/DECISIONS.md: an ended trial or paid
 * plan applies the Free allowance instead of locking every bot at once.
 */
export const FREE_BOT_LIMIT: number = PLAN_CATALOG.free.botLimit

/**
 * The stored status with the clock applied, matching `apps/api`
 * `effectiveStatus`. The contract's `isEntitlementExpired` falls back to
 * `trialEndsAt` even for an active Free plan, which would wrongly lock the Free
 * allowance (docs/DECISIONS.md). Expiry is status-based: an explicit
 * expired/cancelled, a trial whose end has passed, or a paid period that ended.
 */
function effectiveStatus(entitlement: Entitlement, now: number): Entitlement['status'] {
  if (entitlement.status === 'cancelled') return 'cancelled'
  if (entitlement.status === 'expired') return 'expired'
  if (
    entitlement.status === 'trial' &&
    entitlement.trialEndsAt !== null &&
    entitlement.trialEndsAt <= now
  ) {
    return 'expired'
  }
  if (
    entitlement.status === 'active' &&
    entitlement.periodEndsAt !== null &&
    entitlement.periodEndsAt <= now
  ) {
    return 'expired'
  }
  return entitlement.status
}

/** Expiry blocks new bots and new tasks; history stays readable (PRD, A7, B8). */
export function isLocked(entitlement: Entitlement, now: number): boolean {
  const status = effectiveStatus(entitlement, now)
  return status === 'expired' || status === 'cancelled'
}

export function lockedReason(entitlement: Entitlement, now: number): string | null {
  if (!isLocked(entitlement, now)) return null
  return entitlement.plan === 'trial' || entitlement.status === 'trial'
    ? 'Your trial ended. H1Bot falls back to Free, so only the earliest bots can start new tasks.'
    : 'Your plan ended. H1Bot falls back to Free, so only the earliest bots can start new tasks.'
}

/**
 * How many bots may start new work right now. An ended plan falls back to the
 * Free allowance rather than zero (docs/DECISIONS.md).
 */
export function effectiveBotLimit(entitlement: Entitlement, now: number): number {
  return isLocked(entitlement, now) ? FREE_BOT_LIMIT : entitlement.botLimit
}

/**
 * Bots in creation order. The local server lists bots oldest-first
 * (`ORDER BY created_at ASC`); the optional `createdAt` makes the order exact
 * when the renderer has it.
 */
function creationOrder(bots: readonly BotRecord[]): readonly BotRecord[] {
  const complete = bots.every((bot) => typeof bot.createdAt === 'number')
  if (!complete) return bots
  // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 lib: no toSorted
  return [...bots].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

/** The bots that may start new tasks: the earliest within the effective allowance. */
export function usableBotIds(
  bots: readonly BotRecord[],
  entitlement: Entitlement,
  now: number,
): ReadonlySet<string> {
  const limit = Math.max(0, effectiveBotLimit(entitlement, now))
  return new Set(creationOrder(bots).slice(0, limit).map((bot) => bot.id))
}

/** Every bot beyond the effective allowance: history only, no new tasks. */
export function readOnlyBotIds(
  bots: readonly BotRecord[],
  entitlement: Entitlement,
  now: number,
): ReadonlySet<string> {
  const usable = usableBotIds(bots, entitlement, now)
  return new Set(bots.filter((bot) => !usable.has(bot.id)).map((bot) => bot.id))
}

export function readOnlyReason(): string {
  return `This bot is outside the Free allowance of ${FREE_BOT_LIMIT} bots, so it cannot start new tasks. Its history stays available; manage the plan to make it active again.`
}

export function planChip(entitlement: Entitlement, now: number): string {
  if (isLocked(entitlement, now)) return 'Plan ended'
  if (entitlement.status === 'trial' || entitlement.plan === 'trial') {
    const end = entitlement.trialEndsAt ?? now
    return `${daysLeft(end, now)} days left`
  }
  return `${planName(entitlement.plan)} plan`
}

export function planLine(entitlement: Entitlement, now: number): string {
  if (isLocked(entitlement, now)) return 'Plan ended · Free allowance'
  if (entitlement.status === 'trial' || entitlement.plan === 'trial') {
    const end = entitlement.trialEndsAt
    return end === null ? 'Trial' : `Trial ends ${formatDateTime(end)}`
  }
  const end = entitlement.periodEndsAt
  const base = planName(entitlement.plan)
  return end === null ? base : `${base} · renews ${formatDateTime(end)}`
}

export function planName(plan: Entitlement['plan']): string {
  switch (plan) {
    case 'trial':
      return 'Free trial'
    case 'free':
      return 'Free'
    case 'monthly':
      return 'Monthly'
    case 'yearly':
      return 'Yearly'
  }
}

export function buildBanners(
  entitlement: Entitlement,
  connectivity: Connectivity,
  now: number,
  bots: readonly BotRecord[] = [],
): readonly BannerModel[] {
  const banners: BannerModel[] = []
  const trial = entitlement.plan === 'trial' || entitlement.status === 'trial'
  if (isLocked(entitlement, now)) {
    banners.push({
      id: 'trial-ended',
      tone: 'danger',
      title: trial
        ? 'Your trial ended. H1Bot falls back to Free and keeps every history readable.'
        : 'Your plan ended. H1Bot falls back to Free and keeps every history readable.',
      body: `Only the earliest ${FREE_BOT_LIMIT} bots can start new tasks; later bots are read-only and new bots stay locked until the plan is renewed.`,
      actionLabel: 'Manage plan',
    })
  } else {
    if (trial && entitlement.trialEndsAt !== null) {
      const left = daysLeft(entitlement.trialEndsAt, now)
      if (left <= TRIAL_WARNING_DAYS) {
        banners.push({
          id: 'trial-ending',
          tone: 'warning',
          title:
            left <= 0
              ? 'Your trial ends today.'
              : `Your trial ends in ${left} ${left === 1 ? 'day' : 'days'}.`,
          body: 'Pick a plan to keep starting new tasks and bots.',
          actionLabel: 'Manage plan',
        })
      }
    }

    const readOnly = readOnlyBotIds(bots, entitlement, now)
    if (readOnly.size > 0) {
      const usable = bots.length - readOnly.size
      banners.push({
        id: 'free-limit',
        tone: 'warning',
        title: `Free allowance: ${usable} of ${bots.length} bots can start tasks.`,
        body: `The other ${readOnly.size === 1 ? 'bot is' : 'bots are'} read-only. History stays available; upgrade the plan to make ${readOnly.size === 1 ? 'it' : 'them'} active again.`,
        actionLabel: 'Manage plan',
      })
    }
  }
  if (!connectivity.online) {
    const leaseValid = connectivity.leaseExpiresAt !== null && connectivity.leaseExpiresAt > now
    if (leaseValid) {
      banners.push({
        id: 'offline-grace',
        tone: 'warning',
        title: "You're offline.",
        body: `H1bot works until ${formatDateTime(connectivity.leaseExpiresAt ?? now)}, then needs to reconnect.`,
      })
    } else {
      banners.push({
        id: 'lease-expired',
        tone: 'danger',
        title: 'Reconnect to continue.',
        body: 'New tasks are paused until H1bot can check your account. Running work saves its progress and history stays readable.',
      })
    }
  }
  return banners
}
