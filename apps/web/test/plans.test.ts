import { describe, expect, test } from 'bun:test'
import {
  FREE_PLAN,
  MONTHLY_PLAN,
  YEARLY_PLAN,
  PAID_PLANS,
  TRIAL_DAYS,
  formatBots,
  formatPeriod,
  formatPrice,
  planSummary,
} from '../src/content/plans'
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

  test('prices render with the currency and period', () => {
    expect(formatPrice(FREE_PLAN)).toBe('Free')
    expect(formatPrice(MONTHLY_PLAN)).toBe('$299')
    expect(formatPrice(YEARLY_PLAN)).toBe('$2,599')
    expect(formatPeriod(MONTHLY_PLAN)).toBe('per month')
    expect(formatPeriod(FREE_PLAN)).toBe('')
  })

  test('bot limits read as plain sentences', () => {
    expect(formatBots(FREE_PLAN)).toBe('Up to 2 bots')
    expect(formatBots(MONTHLY_PLAN)).toBe('Up to 10 bots')
    expect(formatBots(YEARLY_PLAN)).toBe('Up to 50 bots')
    expect(planSummary(MONTHLY_PLAN)).toContain('$299')
  })
})
