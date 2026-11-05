import { describe, expect, test } from 'bun:test'
import { cronMatches, latestCronTime, nextCronTime, parseCron } from '../src/cron.js'

const MONDAY_0900 = Date.UTC(2026, 0, 5, 9, 0, 0)

describe('cron parsing', () => {
  test('parses lists, ranges, steps and names', () => {
    const schedule = parseCron('*/15 9-17 * JAN-MAR MON-FRI')
    expect([...schedule.minutes].toSorted((a, b) => a - b)).toEqual([0, 15, 30, 45])
    expect([...schedule.hours].toSorted((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect([...schedule.months].toSorted((a, b) => a - b)).toEqual([1, 2, 3])
    expect([...schedule.daysOfWeek].toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
    expect(schedule.dayOfMonthRestricted).toBe(false)
    expect(schedule.dayOfWeekRestricted).toBe(true)
  })

  test('normalises Sunday 7 to 0', () => {
    const schedule = parseCron('0 0 * * 7')
    expect(schedule.daysOfWeek.has(0)).toBe(true)
    expect(schedule.daysOfWeek.has(7)).toBe(false)
  })

  test('accepts a single value, a list and a named month', () => {
    const schedule = parseCron('5,10 0 1,15 DEC *')
    expect([...schedule.minutes].toSorted((a, b) => a - b)).toEqual([5, 10])
    expect([...schedule.daysOfMonth].toSorted((a, b) => a - b)).toEqual([1, 15])
    expect(schedule.months.has(12)).toBe(true)
  })

  test.each([
    ['* * * *', 'five fields'],
    ['60 * * * *', 'out of range'],
    ['* 24 * * *', 'out of range'],
    ['* * 0 * *', 'out of range'],
    ['* * * 13 *', 'out of range'],
    ['* * * * 8', 'out of range'],
    ['*/0 * * * *', 'step'],
    ['5-1 * * * *', 'range'],
    ['1,,2 * * * *', 'Empty'],
    ['foo * * * *', 'Invalid'],
    ['* * * * MONDAY', 'Invalid'],
  ])('rejects %s', (expression, message) => {
    expect(() => parseCron(expression)).toThrow(new RegExp(message, 'i'))
  })
})

describe('cron matching', () => {
  test('matches UTC minute fields', () => {
    const schedule = parseCron('*/15 9-17 * * MON-FRI')
    expect(cronMatches(schedule, MONDAY_0900)).toBe(true)
    expect(cronMatches(schedule, MONDAY_0900 + 30 * 60_000)).toBe(true)
    expect(cronMatches(schedule, MONDAY_0900 + 31 * 60_000)).toBe(false)
    expect(cronMatches(schedule, Date.UTC(2026, 0, 10, 9, 0))).toBe(false) // Saturday
    expect(cronMatches(schedule, Date.UTC(2026, 0, 5, 18, 0))).toBe(false)
  })

  test('day-of-month and day-of-week together are OR-ed', () => {
    const schedule = parseCron('0 0 13 * FRI')
    expect(cronMatches(schedule, Date.UTC(2026, 0, 13, 0, 0))).toBe(true) // Tuesday the 13th
    expect(cronMatches(schedule, Date.UTC(2026, 0, 9, 0, 0))).toBe(true) // Friday the 9th
    expect(cronMatches(schedule, Date.UTC(2026, 0, 12, 0, 0))).toBe(false) // Monday the 12th
  })

  test('restricted day-of-month only', () => {
    const schedule = parseCron('0 0 1 * *')
    expect(cronMatches(schedule, Date.UTC(2026, 1, 1, 0, 0))).toBe(true)
    expect(cronMatches(schedule, Date.UTC(2026, 1, 2, 0, 0))).toBe(false)
  })
})

describe('cron neighbours', () => {
  test('finds the latest slot at or before a time', () => {
    const schedule = parseCron('0 0 * * *')
    expect(latestCronTime(schedule, MONDAY_0900)).toBe(Date.UTC(2026, 0, 5, 0, 0))
  })

  test('finds the next slot strictly after a time', () => {
    const schedule = parseCron('0 0 * * *')
    expect(nextCronTime(schedule, MONDAY_0900)).toBe(Date.UTC(2026, 0, 6, 0, 0))
  })

  test('rounds a slot time down to the minute', () => {
    const schedule = parseCron('* * * * *')
    expect(latestCronTime(schedule, MONDAY_0900 + 59_999)).toBe(MONDAY_0900)
  })
})
