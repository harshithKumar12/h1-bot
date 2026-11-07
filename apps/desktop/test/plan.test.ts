import { describe, expect, test } from 'vitest'
import type { Entitlement } from '@h1bot/contracts'
import type { BotRecord } from '../src/renderer/data/types'
import { DEFAULT_MODEL } from '../src/renderer/data/types'
import {
  FREE_BOT_LIMIT,
  buildBanners,
  effectiveBotLimit,
  readOnlyBotIds,
  usableBotIds,
} from '../src/renderer/lib/plan'

const NOW = Date.UTC(2026, 10, 7, 9, 0, 0)
const DAY = 24 * 60 * 60 * 1000

function bot(id: string, createdAt: number): BotRecord {
  return {
    id,
    name: id,
    initials: id.slice(0, 2).toUpperCase(),
    tint: 'sky',
    status: 'idle',
    lastActivity: 'Idle',
    lastActivityAt: NOW - DAY,
    createdAt,
    unread: 0,
    workspaceDir: `C:\\work\\${id}`,
    permissionLevel: 'workspace_write',
    model: DEFAULT_MODEL,
    standingInstructions: '',
  }
}

function entitlement(overrides: Partial<Entitlement> = {}): Entitlement {
  return {
    accountId: 'acct_test',
    plan: 'free',
    status: 'active',
    botLimit: 2,
    botsUsed: 4,
    deviceLimit: 2,
    trialEndsAt: NOW - 30 * DAY,
    periodEndsAt: null,
    features: { automation: false, integrations: false },
    updatedAt: NOW - DAY,
    ...overrides,
  }
}

const FOUR = [
  bot('a', NOW - 40 * DAY),
  bot('b', NOW - 30 * DAY),
  bot('c', NOW - 20 * DAY),
  bot('d', NOW - 10 * DAY),
]

describe('Free allowance (DECISIONS 1)', () => {
  test('the Free allowance is the contract catalogue value', () => {
    expect(FREE_BOT_LIMIT).toBe(2)
  })

  test('a paid, active plan keeps its full allowance', () => {
    const ent = entitlement({ plan: 'monthly', status: 'active', botLimit: 10, periodEndsAt: NOW + DAY })
    expect(effectiveBotLimit(ent, NOW)).toBe(10)
    expect(readOnlyBotIds(FOUR, ent, NOW).size).toBe(0)
  })

  test('an active Free account keeps only the earliest bots usable', () => {
    const ent = entitlement()
    expect([...usableBotIds(FOUR, ent, NOW)]).toEqual(['a', 'b'])
    expect([...readOnlyBotIds(FOUR, ent, NOW)]).toEqual(['c', 'd'])
  })

  test('an ended plan falls back to the Free allowance, not to zero', () => {
    const ent = entitlement({
      plan: 'monthly',
      status: 'expired',
      botLimit: 10,
      periodEndsAt: NOW - DAY,
    })
    expect(effectiveBotLimit(ent, NOW)).toBe(FREE_BOT_LIMIT)
    expect([...usableBotIds(FOUR, ent, NOW)]).toEqual(['a', 'b'])
    expect(readOnlyBotIds(FOUR, ent, NOW).has('c')).toBe(true)
  })

  test('creation time decides the usable set even when the list is shuffled', () => {
    const ent = entitlement()
    const shuffled = [FOUR[2]!, FOUR[0]!, FOUR[3]!, FOUR[1]!]
    expect([...usableBotIds(shuffled, ent, NOW)]).toEqual(['a', 'b'])
    expect([...readOnlyBotIds(shuffled, ent, NOW)]).toEqual(['c', 'd'])
  })

  test('bots without a createdAt keep the oldest-first list order', () => {
    const ent = entitlement()
    const legacy = FOUR.map((entry) => ({ ...entry, createdAt: undefined }))
    expect([...readOnlyBotIds(legacy, ent, NOW)]).toEqual(['c', 'd'])
  })
})

describe('plan banners (D13)', () => {
  test('the Free allowance warns about read-only bots without blocking history', () => {
    const banners = buildBanners(entitlement(), { online: true, leaseExpiresAt: null }, NOW, FOUR)
    const free = banners.find((banner) => banner.id === 'free-limit')
    expect(free?.tone).toBe('warning')
    expect(free?.title).toContain('2 of 4 bots')
    expect(free?.body).toContain('read-only')
  })

  test('an ended plan shows the fallback banner and keeps the offline banner', () => {
    const banners = buildBanners(
      entitlement({ plan: 'trial', status: 'expired', trialEndsAt: NOW - DAY }),
      { online: false, leaseExpiresAt: NOW - 1 },
      NOW,
      FOUR,
    )
    expect(banners.map((banner) => banner.id)).toContain('trial-ended')
    expect(banners.map((banner) => banner.id)).toContain('lease-expired')
  })
})
