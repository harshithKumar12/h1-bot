import { isEntitlementExpired, type Entitlement } from '@h1bot/contracts'
import type { Connectivity } from '../data/types'
import { daysLeft, formatDateTime } from './format'

export type BannerTone = 'info' | 'warning' | 'danger'

export interface BannerModel {
  readonly id: 'trial-ended' | 'offline-grace' | 'lease-expired'
  readonly tone: BannerTone
  readonly title: string
  readonly body?: string
  readonly actionLabel?: string
}

/** Expiry blocks new bots and tasks but keeps history readable (PRD, A7, B8). */
export function isLocked(entitlement: Entitlement, now: number): boolean {
  return isEntitlementExpired(entitlement, now)
}

export function lockedReason(entitlement: Entitlement, now: number): string | null {
  if (!isLocked(entitlement, now)) return null
  return entitlement.plan === 'trial' || entitlement.status === 'trial'
    ? 'Your trial ended. You can read your history, but you cannot start new tasks or bots.'
    : 'Your plan ended. You can read your history, but you cannot start new tasks or bots.'
}

export function planChip(entitlement: Entitlement, now: number): string {
  if (isLocked(entitlement, now)) return 'Plan expired'
  if (entitlement.status === 'trial' || entitlement.plan === 'trial') {
    const end = entitlement.trialEndsAt ?? now
    return `${daysLeft(end, now)} days left`
  }
  return `${planName(entitlement.plan)} plan`
}

export function planLine(entitlement: Entitlement, now: number): string {
  if (isLocked(entitlement, now)) return 'Plan expired'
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
): readonly BannerModel[] {
  const banners: BannerModel[] = []
  if (isLocked(entitlement, now)) {
    const trial = entitlement.plan === 'trial' || entitlement.status === 'trial'
    banners.push({
      id: 'trial-ended',
      tone: 'danger',
      title: trial
        ? 'Your trial ended. You can read your history and finish running work, but you cannot start new tasks or bots.'
        : 'Your plan ended. You can read your history and finish running work, but you cannot start new tasks or bots.',
      actionLabel: 'Manage plan',
    })
  }
  if (!connectivity.online) {
    const leaseValid = connectivity.leaseExpiresAt !== null && connectivity.leaseExpiresAt > now
    if (leaseValid) {
      banners.push({
        id: 'offline-grace',
        tone: 'warning',
        title: "You're offline.",
        body: `H1Bot works until ${formatDateTime(connectivity.leaseExpiresAt ?? now)}, then needs to reconnect.`,
      })
    } else {
      banners.push({
        id: 'lease-expired',
        tone: 'danger',
        title: 'Reconnect to continue.',
        body: 'New tasks are paused until H1Bot can check your account. Running work saves its progress and history stays readable.',
      })
    }
  }
  return banners
}
