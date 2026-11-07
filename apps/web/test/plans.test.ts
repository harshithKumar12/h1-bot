import { describe, expect, test } from 'bun:test'
import {
  FREE_PLAN,
  MONTHLY_PLAN,
  YEARLY_PLAN,
  PAID_PLANS,
  TRIAL_DAYS,
  formatBots,
  formatMoney,
  formatPeriod,
  formatPrice,
  planSummary,
} from '../src/content/plans'
import { CURRENCY } from '../src/config/billing'
import { PLANS, PLAN_BY_ID } from '../src/content/plans.generated'

describe('plan table (W6)', () => {
  test('the trial is 10 days, per the PRD, not design.md', () => {
    expect(TRIAL_DAYS).toBe(10)
  })

  test('Free is 0 for 2 bots', () => {
    expect(FREE_PLAN.price).toBe(0)
    expect(FREE_PLAN.bots).toBe(2)
  })

  test('Monthly is 299 per month for 10 bots', () => {
    expect(MONTHLY_PLAN.price).toBe(299)
    expect(MONTHLY_PLAN.period).toBe('month')
    expect(MONTHLY_PLAN.bots).toBe(10)
  })

  test('Yearly is 2599 per year for 50 bots', () => {
    expect(YEARLY_PLAN.price).toBe(2599)
    expect(YEARLY_PLAN.period).toBe('year')
    expect(YEARLY_PLAN.bots).toBe(50)
  })

  test('the generated table is the only source, and has exactly three plans', () => {
    expect(PLANS).toHaveLength(3)
    expect(PLANS.map((plan) => plan.id)).toEqual(['free', 'monthly', 'yearly'])
    expect(PLAN_BY_ID['monthly']?.price).toBe(299)
    expect(PAID_PLANS).toHaveLength(2)
  })

  test('prices use the configured currency and never invent a symbol', () => {
    expect(formatPrice(FREE_PLAN)).toBe('Free')
    expect(formatMoney(299, 'USD')).toBe('$299')
    expect(formatMoney(2599, 'INR')).toBe('₹2,599')
    // No currency configured: a neutral number, no guessed symbol.
    expect(formatMoney(299, '')).toBe('299')
    expect(formatPeriod(MONTHLY_PLAN)).toBe('per month')
    expect(formatPeriod(FREE_PLAN)).toBe('')
  })

  test('the generated table carries no currency, because the provider is undecided', () => {
    expect(CURRENCY).toBe('')
    for (const plan of PLANS) {
      expect(plan).not.toHaveProperty('currency')
    }
  })

  test('bot limits read as plain sentences', () => {
    expect(formatBots(FREE_PLAN)).toBe('Up to 2 bots')
    expect(formatBots(MONTHLY_PLAN)).toBe('Up to 10 bots')
    expect(formatBots(YEARLY_PLAN)).toBe('Up to 50 bots')
    expect(planSummary(MONTHLY_PLAN)).toContain(formatMoney(MONTHLY_PLAN.price))
  })
})
