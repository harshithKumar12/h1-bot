// AUTO-GENERATED from docs/PRD.md § Plans — do not edit by hand.
// Regenerate with `bun run generate:pricing` (runs as part of `build`).
// Prices, periods and bot limits are read from the authoritative plan table.

export interface Plan {
  readonly id: string
  readonly name: string
  readonly price: number
  readonly period: 'month' | 'year' | null
  readonly bots: number | null
  readonly notes: string
  readonly trialDays: number | null
}

export const TRIAL_DAYS: number = 10

export const PLANS: readonly Plan[] = [
  {
    "id": "free",
    "name": "Free",
    "price": 0,
    "period": null,
    "bots": 2,
    "notes": "Open question: whether this is the post-trial fallback",
    "trialDays": null
  },
  {
    "id": "monthly",
    "name": "Monthly",
    "price": 299,
    "period": "month",
    "bots": 10,
    "notes": "Integrations, automation",
    "trialDays": null
  },
  {
    "id": "yearly",
    "name": "Yearly",
    "price": 2599,
    "period": "year",
    "bots": 50,
    "notes": "Enterprise, automation manager",
    "trialDays": null
  }
] as const

export const PLAN_BY_ID: Readonly<Record<string, Plan>> = Object.fromEntries(
  PLANS.map((plan) => [plan.id, plan]),
)
