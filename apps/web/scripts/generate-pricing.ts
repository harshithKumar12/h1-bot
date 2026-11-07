/**
 * Generates the plan data module from the authoritative plan table.
 *
 * Source: docs/PRD.md § Plans (pricing authority per docs/PROGRESS.md S0 notes).
 * `docs/design.md` § 0.4 asks for `docs/PRICING_INPUTS.md`; that file does not
 * exist in this checkout, and the PRD table is the documented authority, so the
 * PRD is what this reads. No price is typed into a component by hand.
 *
 * Currency is deliberately absent: the payment provider and currency are not
 * decided (docs/DECISIONS.md). The website reads `VITE_CURRENCY` at build time
 * and shows a neutral number when it is unset.
 *
 * Output: src/content/plans.generated.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..')
const prdPath = join(repoRoot, 'docs', 'PRD.md')
const outDir = join(here, '..', 'src', 'content')

const prd = readFileSync(prdPath, 'utf8')
const section = prd.split(/^## Plans$/m)[1]?.split(/^## /m)[0]
if (!section) throw new Error('PRD.md: "## Plans" section not found')

const rows = section
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('|') && !/^\|[\s-]+\|/.test(line))
  .slice(1)
  .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))

if (rows.length === 0) throw new Error('PRD.md: plan table has no rows')

type Plan = {
  id: string
  name: string
  price: number
  period: 'month' | 'year' | null
  bots: number | null
  notes: string
  trialDays: number | null
}

const plans: Plan[] = []
let trialDays: number | null = null

for (const row of rows) {
  const [rawName, rawPrice, rawBots, rawNotes] = row
  if (!rawName || rawPrice === undefined) throw new Error(`PRD.md: malformed plan row ${JSON.stringify(row)}`)
  const id = rawName.toLowerCase()
  if (id === 'trial') {
    const days = Number.parseInt(rawPrice, 10)
    if (!Number.isFinite(days)) throw new Error(`PRD.md: trial duration is not a number: ${rawPrice}`)
    trialDays = days
    continue
  }
  const price = Number.parseInt(rawPrice.replace(/[^0-9]/g, ''), 10)
  if (!Number.isFinite(price)) throw new Error(`PRD.md: price is not a number: ${rawPrice}`)
  const pricePeriod = /\/\s*month/i.test(rawPrice) ? 'month' : /\/\s*year/i.test(rawPrice) ? 'year' : null
  const bots = Number.parseInt(rawBots ?? '', 10)
  plans.push({
    id,
    name: rawName,
    price,
    period: pricePeriod,
    bots: Number.isFinite(bots) ? bots : null,
    notes: rawNotes ?? '',
    trialDays: null,
  })
}

if (trialDays === null) throw new Error('PRD.md: trial row not found')
if (plans.length === 0) throw new Error('PRD.md: no paid or free plans found')

const body = `// AUTO-GENERATED from docs/PRD.md § Plans — do not edit by hand.
// Regenerate with \`bun run generate:pricing\` (runs as part of \`build\`).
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

export const TRIAL_DAYS: number = ${trialDays}

export const PLANS: readonly Plan[] = ${JSON.stringify(plans, null, 2)} as const

export const PLAN_BY_ID: Readonly<Record<string, Plan>> = Object.fromEntries(
  PLANS.map((plan) => [plan.id, plan]),
)
`

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'plans.generated.ts'), body, 'utf8')
console.log(`generated ${plans.length} plans and a ${trialDays}-day trial from docs/PRD.md`)
