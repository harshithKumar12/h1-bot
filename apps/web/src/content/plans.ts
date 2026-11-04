import { PLANS, TRIAL_DAYS, type Plan } from './plans.generated'

/**
 * Copy and formatting for the plan data. Prices and limits come from
 * `plans.generated.ts`, which is generated at build time from the plan table in
 * `docs/PRD.md` (the authoritative source; `docs/PRICING_INPUTS.md` referenced by
 * docs/design.md does not exist in this repository). No price is typed by hand here.
 */

export type { Plan }
export { TRIAL_DAYS }

export const FREE_PLAN: Plan = requirePlan('free')
export const MONTHLY_PLAN: Plan = requirePlan('monthly')
export const YEARLY_PLAN: Plan = requirePlan('yearly')

export const PAID_PLANS: readonly Plan[] = [MONTHLY_PLAN, YEARLY_PLAN]

function requirePlan(id: string): Plan {
  const plan = PLANS.find((candidate) => candidate.id === id)
  if (!plan) throw new Error(`Plan "${id}" is missing from the generated plan table.`)
  return plan
}

const currencyFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})

export function formatPrice(plan: Plan): string {
  if (plan.price === 0) return 'Free'
  return currencyFormat.format(plan.price)
}

export function formatPeriod(plan: Plan): string {
  return plan.period ? `per ${plan.period}` : ''
}

export function formatBots(plan: Plan): string {
  if (plan.bots === null) return 'Bot allowance confirmed at checkout'
  return plan.bots === 1 ? '1 bot' : `Up to ${plan.bots} bots`
}

export function planSummary(plan: Plan): string {
  if (plan.price === 0) return `${formatBots(plan)}, no card needed`
  return `${formatPrice(plan)} ${formatPeriod(plan)} · ${formatBots(plan)}`
}

/** Trial length in the copy that design.md §1 and §7 still state as 7 days. */
export const TRIAL_SUMMARY = `${TRIAL_DAYS} days free, up to ${formatBots(FREE_PLAN).replace('Up to ', '')}.`

export const TRIAL_LINE = `${TRIAL_DAYS}-day free trial. No card needed.`
