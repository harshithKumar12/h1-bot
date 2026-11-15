import { describe, expect, test } from 'bun:test'
import {
  ConnectorError,
  DEFAULT_QUIET_HOURS,
  isQuietNow,
  mayNotifyDuringQuiet,
  normalizeQuietHours,
} from '../src/index.js'

function utc(year: number, month: number, day: number, hour: number, minute = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0)
}

const WINDOW = normalizeQuietHours({
  enabled: true,
  start: '22:00',
  end: '07:00',
  timeZone: 'UTC',
  allowUrgent: false,
})

describe('quiet hours', () => {
  test('the default is off and an equal start/end is an empty window', () => {
    expect(DEFAULT_QUIET_HOURS.enabled).toBe(false)
    expect(isQuietNow(DEFAULT_QUIET_HOURS, utc(2026, 11, 15, 23))).toBe(false)
    const empty = normalizeQuietHours({ enabled: true, start: '09:00', end: '09:00' })
    expect(isQuietNow(empty, utc(2026, 11, 15, 9))).toBe(false)
  })

  test('a window that wraps midnight covers the evening and the early morning', () => {
    expect(isQuietNow(WINDOW, utc(2026, 11, 15, 21, 59))).toBe(false)
    expect(isQuietNow(WINDOW, utc(2026, 11, 15, 22, 0))).toBe(true)
    expect(isQuietNow(WINDOW, utc(2026, 11, 15, 23, 30))).toBe(true)
    expect(isQuietNow(WINDOW, utc(2026, 11, 16, 0, 0))).toBe(true)
    expect(isQuietNow(WINDOW, utc(2026, 11, 16, 6, 59))).toBe(true)
    expect(isQuietNow(WINDOW, utc(2026, 11, 16, 7, 0))).toBe(false)
    expect(isQuietNow(WINDOW, utc(2026, 11, 16, 12, 0))).toBe(false)
  })

  test('a daytime window does not wrap', () => {
    const siesta = normalizeQuietHours({ enabled: true, start: '13:00', end: '15:00' })
    expect(isQuietNow(siesta, utc(2026, 11, 15, 12, 59))).toBe(false)
    expect(isQuietNow(siesta, utc(2026, 11, 15, 13, 0))).toBe(true)
    expect(isQuietNow(siesta, utc(2026, 11, 15, 14, 59))).toBe(true)
    expect(isQuietNow(siesta, utc(2026, 11, 15, 15, 0))).toBe(false)
  })

  test('the window follows the configured IANA zone, not the host zone', () => {
    const ist = normalizeQuietHours({
      enabled: true,
      start: '22:00',
      end: '07:00',
      timeZone: 'Asia/Kolkata',
    })
    // 16:30 UTC is 22:00 in Asia/Kolkata (UTC+05:30).
    expect(isQuietNow(ist, utc(2026, 11, 15, 16, 29))).toBe(false)
    expect(isQuietNow(ist, utc(2026, 11, 15, 16, 30))).toBe(true)
    // 01:00 UTC is 06:30 IST, still inside the window.
    expect(isQuietNow(ist, utc(2026, 11, 16, 1, 0))).toBe(true)
    // 02:00 UTC is 07:30 IST, outside it.
    expect(isQuietNow(ist, utc(2026, 11, 16, 2, 0))).toBe(false)
  })

  test('an urgent nudge breaks through only when explicitly allowed', () => {
    expect(mayNotifyDuringQuiet(WINDOW, 'high')).toBe(false)
    const allow = normalizeQuietHours({ ...WINDOW, allowUrgent: true })
    expect(mayNotifyDuringQuiet(allow, 'high')).toBe(true)
    expect(mayNotifyDuringQuiet(allow, 'normal')).toBe(false)
    expect(mayNotifyDuringQuiet(allow, 'low')).toBe(false)
  })

  test('bad configuration is refused with a typed error', () => {
    for (const bad of [
      { start: '25:00' },
      { end: '7pm' },
      { timeZone: 'Mars/Olympus' },
    ]) {
      try {
        normalizeQuietHours(bad)
        throw new Error('expected a refusal')
      } catch (error) {
        expect(error).toBeInstanceOf(ConnectorError)
        expect((error as ConnectorError).code).toBe('invalid_config')
      }
    }
  })
})
