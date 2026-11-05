import { AutomationError } from './errors.js'

/**
 * Minimal five-field cron parser (minute hour day-of-month month day-of-week).
 * All evaluation is UTC: the automation manager deliberately does not guess a
 * local timezone. Supports `*`, lists, ranges, steps, and JAN–DEC / SUN–SAT
 * names. Day-of-week 7 is normalised to Sunday (0).
 */
export interface CronSchedule {
  readonly expression: string
  readonly minutes: ReadonlySet<number>
  readonly hours: ReadonlySet<number>
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  readonly dayOfMonthRestricted: boolean
  readonly dayOfWeekRestricted: boolean
}

const MONTH_NAMES: Readonly<Record<string, number>> = Object.freeze({
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
})

const DAY_NAMES: Readonly<Record<string, number>> = Object.freeze({
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
})

const TWO_YEARS_IN_MINUTES = 366 * 24 * 60 * 2

interface FieldBounds {
  readonly min: number
  readonly max: number
  readonly names?: Readonly<Record<string, number>>
}

function parseAtom(raw: string, bounds: FieldBounds, field: string): number {
  const upper = raw.trim().toUpperCase()
  const named = bounds.names?.[upper]
  if (named !== undefined) return named
  if (!/^\d+$/.test(upper)) {
    throw new AutomationError('invalid_definition', `Invalid ${field} value "${raw}"`)
  }
  const value = Number(upper)
  if (value < bounds.min || value > bounds.max) {
    throw new AutomationError('invalid_definition', `${field} value ${value} is out of range ${bounds.min}-${bounds.max}`)
  }
  return value
}

function parseField(raw: string, bounds: FieldBounds, field: string): Set<number> {
  const values = new Set<number>()
  for (const part of raw.split(',')) {
    const token = part.trim()
    if (token === '') throw new AutomationError('invalid_definition', `Empty ${field} field segment`)
    const [base, stepRaw] = token.split('/')
    if (base === undefined) throw new AutomationError('invalid_definition', `Invalid ${field} field "${token}"`)
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) {
      throw new AutomationError('invalid_definition', `Invalid ${field} step "${token}"`)
    }

    if (base === '*') {
      for (let value = bounds.min; value <= bounds.max; value += 1) {
        if ((value - bounds.min) % step === 0) values.add(value)
      }
      continue
    }
    if (base.includes('-')) {
      const [startRaw, endRaw] = base.split('-')
      if (startRaw === undefined || endRaw === undefined) {
        throw new AutomationError('invalid_definition', `Invalid ${field} range "${base}"`)
      }
      const start = parseAtom(startRaw, bounds, field)
      const end = parseAtom(endRaw, bounds, field)
      if (end < start) throw new AutomationError('invalid_definition', `Invalid ${field} range "${base}"`)
      for (let value = start; value <= end; value += step) values.add(value)
      continue
    }
    const value = parseAtom(base, bounds, field)
    values.add(value)
  }
  return values
}

export function parseCron(expression: string): CronSchedule {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new AutomationError('invalid_definition', 'A cron expression needs exactly five fields')
  }
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields
  if (
    minuteRaw === undefined ||
    hourRaw === undefined ||
    domRaw === undefined ||
    monthRaw === undefined ||
    dowRaw === undefined
  ) {
    throw new AutomationError('invalid_definition', 'A cron expression needs exactly five fields')
  }

  const daysOfWeek = parseField(dowRaw, { min: 0, max: 7, names: DAY_NAMES }, 'day-of-week')
  if (daysOfWeek.has(7)) {
    daysOfWeek.add(0)
    daysOfWeek.delete(7)
  }

  return Object.freeze({
    expression: fields.join(' '),
    minutes: parseField(minuteRaw, { min: 0, max: 59 }, 'minute'),
    hours: parseField(hourRaw, { min: 0, max: 23 }, 'hour'),
    daysOfMonth: parseField(domRaw, { min: 1, max: 31 }, 'day-of-month'),
    months: parseField(monthRaw, { min: 1, max: 12, names: MONTH_NAMES }, 'month'),
    daysOfWeek,
    dayOfMonthRestricted: domRaw !== '*',
    dayOfWeekRestricted: dowRaw !== '*',
  })
}

export function cronMatches(schedule: CronSchedule, at: number): boolean {
  const date = new Date(at)
  if (
    !schedule.minutes.has(date.getUTCMinutes()) ||
    !schedule.hours.has(date.getUTCHours()) ||
    !schedule.months.has(date.getUTCMonth() + 1)
  ) {
    return false
  }
  const dom = schedule.daysOfMonth.has(date.getUTCDate())
  const dow = schedule.daysOfWeek.has(date.getUTCDay())
  if (schedule.dayOfMonthRestricted && schedule.dayOfWeekRestricted) return dom || dow
  if (schedule.dayOfMonthRestricted) return dom
  if (schedule.dayOfWeekRestricted) return dow
  return true
}

function floorToMinute(at: number): number {
  return Math.floor(at / 60_000) * 60_000
}

/** The latest matching minute at or before `at`, or null within a two-year scan. */
export function latestCronTime(schedule: CronSchedule, at: number): number | null {
  let cursor = floorToMinute(at)
  for (let offset = 0; offset <= TWO_YEARS_IN_MINUTES; offset += 1) {
    if (cronMatches(schedule, cursor)) return cursor
    cursor -= 60_000
  }
  return null
}

/** The first matching minute strictly after `after`, or null within a two-year scan. */
export function nextCronTime(schedule: CronSchedule, after: number): number | null {
  let cursor = floorToMinute(after) + 60_000
  for (let offset = 0; offset <= TWO_YEARS_IN_MINUTES; offset += 1) {
    if (cronMatches(schedule, cursor)) return cursor
    cursor += 60_000
  }
  return null
}
