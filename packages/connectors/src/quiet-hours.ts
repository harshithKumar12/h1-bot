import { ConnectorError } from './errors.js'
import { parseClockTime } from './util.js'

/**
 * A local quiet window in the user's own time zone. Inside the window the loop
 * still records a nudge in the in-app inbox (which is silent) but does not ask
 * the notifier to interrupt; `flushQuiet` releases the held notifications when
 * the window ends. An urgent nudge may break through only when `allowUrgent` is
 * explicitly on.
 */
export interface QuietHoursConfig {
  readonly enabled: boolean
  /** `HH:MM` in the configured zone. */
  readonly start: string
  readonly end: string
  /** IANA zone, e.g. `Asia/Kolkata`. */
  readonly timeZone: string
  readonly allowUrgent: boolean
}

export const DEFAULT_QUIET_HOURS: QuietHoursConfig = Object.freeze({
  enabled: false,
  start: '22:00',
  end: '07:00',
  timeZone: 'UTC',
  allowUrgent: false,
})

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone)
  if (cached !== undefined) return cached
  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    throw new ConnectorError('invalid_config', 'quietHours.timeZone is not a known IANA zone', {
      timeZone: timeZone.slice(0, 64),
    })
  }
  formatters.set(timeZone, formatter)
  return formatter
}

export function normalizeQuietHours(
  config: Partial<QuietHoursConfig> = {},
): QuietHoursConfig {
  const merged: QuietHoursConfig = {
    enabled: config.enabled ?? DEFAULT_QUIET_HOURS.enabled,
    start: config.start ?? DEFAULT_QUIET_HOURS.start,
    end: config.end ?? DEFAULT_QUIET_HOURS.end,
    timeZone: config.timeZone ?? DEFAULT_QUIET_HOURS.timeZone,
    allowUrgent: config.allowUrgent ?? DEFAULT_QUIET_HOURS.allowUrgent,
  }
  if (typeof merged.enabled !== 'boolean' || typeof merged.allowUrgent !== 'boolean') {
    throw new ConnectorError('invalid_config', 'quietHours flags must be booleans')
  }
  if (parseClockTime(merged.start) === undefined || parseClockTime(merged.end) === undefined) {
    throw new ConnectorError('invalid_config', 'quietHours times must be HH:MM in 24-hour form')
  }
  formatterFor(merged.timeZone)
  return Object.freeze(merged)
}

function minuteOfDay(config: QuietHoursConfig, now: number): number {
  const parts = formatterFor(config.timeZone).formatToParts(new Date(now))
  let hour: number | undefined
  let minute: number | undefined
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value)
    if (part.type === 'minute') minute = Number(part.value)
  }
  if (hour === undefined || minute === undefined || !Number.isFinite(hour) || !Number.isFinite(minute)) {
    throw new ConnectorError('invalid_config', 'Could not read the local clock for quiet hours')
  }
  return hour * 60 + minute
}

/** True when `now` falls inside the configured window (midnight wrap included). */
export function isQuietNow(config: QuietHoursConfig, now: number): boolean {
  if (!config.enabled) return false
  const start = parseClockTime(config.start)
  const end = parseClockTime(config.end)
  if (start === undefined || end === undefined) {
    throw new ConnectorError('invalid_config', 'quietHours times must be HH:MM in 24-hour form')
  }
  // start === end is an empty window, not an all-day mute.
  if (start === end) return false
  const current = minuteOfDay(config, now)
  if (start < end) return current >= start && current < end
  return current >= start || current < end
}

/** An urgent nudge may skip a quiet window only when the user allowed it. */
export function mayNotifyDuringQuiet(
  config: QuietHoursConfig,
  priority: 'low' | 'normal' | 'high',
): boolean {
  return config.enabled && config.allowUrgent && priority === 'high'
}
