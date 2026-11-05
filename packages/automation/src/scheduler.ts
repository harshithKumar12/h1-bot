import { AutomationError } from './errors.js'
import { requireFlag, type AutomationFlags } from './flags.js'
import { latestCronTime, parseCron } from './cron.js'
import type {
  ProactiveFire,
  ProactivePolicy,
  ProactivePolicyInput,
  ScheduleTrigger,
  TriggerLedger,
} from './types.js'
import { newId } from './util.js'

const MIN_EVERY_MS = 60_000
const MAX_EVERY_MS = 7 * 24 * 60 * 60_000

function invalid(message: string): never {
  throw new AutomationError('invalid_definition', message)
}

/** The most recent cron slot a schedule trigger should run for, if any. */
export function dueScheduleSlot(trigger: ScheduleTrigger, now: number): number | null {
  const schedule = parseCron(trigger.cron)
  const latest = latestCronTime(schedule, now)
  if (latest === null) return null
  if (trigger.lastSlot === undefined) {
    if (trigger.catchUp === true) return latest
    return latest >= now - 60_000 ? latest : null
  }
  return latest > trigger.lastSlot ? latest : null
}

function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

function inQuietHours(at: number, quiet: { startHour: number; endHour: number }): boolean {
  if (quiet.startHour === quiet.endHour) return false
  const hour = new Date(at).getUTCHours()
  return quiet.startHour < quiet.endHour
    ? hour >= quiet.startHour && hour < quiet.endHour
    : hour >= quiet.startHour || hour < quiet.endHour
}

/**
 * M2: proactive, always-on policies. A policy is a cadence plus a daily cap and
 * optional quiet hours. It is flag-gated and still goes through the same
 * entitlement gate and durable runner as every other automation run.
 */
export class AlwaysOnScheduler {
  private readonly policies = new Map<string, ProactivePolicy>()
  private readonly dailyCounts = new Map<string, number>()
  private readonly ledger: TriggerLedger
  private readonly flags: AutomationFlags
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(options: {
    readonly ledger: TriggerLedger
    readonly flags: AutomationFlags
    readonly now?: () => number
  }) {
    this.ledger = options.ledger
    this.flags = options.flags
    this.now = options.now ?? Date.now
  }

  register(input: ProactivePolicyInput): ProactivePolicy {
    const id = input.id === undefined ? newId('proactive') : input.id
    if (this.policies.has(id)) throw new AutomationError('already_exists', `Policy ${id} already exists`)
    if (typeof input.accountId !== 'string' || input.accountId === '') invalid('policy.accountId is required')
    if (typeof input.workflowId !== 'string' || input.workflowId === '') invalid('policy.workflowId is required')
    if (!Number.isInteger(input.everyMs) || input.everyMs < MIN_EVERY_MS || input.everyMs > MAX_EVERY_MS) {
      invalid(`policy.everyMs must be between ${MIN_EVERY_MS} and ${MAX_EVERY_MS}`)
    }
    if (!Number.isInteger(input.maxRunsPerDay) || input.maxRunsPerDay < 1 || input.maxRunsPerDay > 1000) {
      invalid('policy.maxRunsPerDay must be between 1 and 1000')
    }
    if (input.quietHours !== undefined) {
      const { startHour, endHour } = input.quietHours
      if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) invalid('quietHours.startHour is invalid')
      if (!Number.isInteger(endHour) || endHour < 0 || endHour > 23) invalid('quietHours.endHour is invalid')
    }
    const policy: ProactivePolicy = Object.freeze({
      id,
      accountId: input.accountId,
      workflowId: input.workflowId,
      everyMs: input.everyMs,
      enabled: input.enabled ?? true,
      ...(input.startAt === undefined ? { lastSlot: this.now() } : { startAt: input.startAt }),
      maxRunsPerDay: input.maxRunsPerDay,
      ...(input.quietHours === undefined ? {} : { quietHours: input.quietHours }),
    })
    this.policies.set(id, policy)
    return policy
  }

  list(accountId?: string): ProactivePolicy[] {
    const all = [...this.policies.values()]
    return accountId === undefined ? all : all.filter((policy) => policy.accountId === accountId)
  }

  remove(id: string): boolean {
    return this.policies.delete(id)
  }

  /** Evaluate all policies once. Pure except for the dedupe ledger and counters. */
  async tick(at: number = this.now()): Promise<ProactiveFire[]> {
    requireFlag(this.flags, 'alwaysOn')
    const fires: ProactiveFire[] = []
    for (const policy of this.policies.values()) {
      if (!policy.enabled) continue
      if (policy.startAt !== undefined && at < policy.startAt) continue
      const anchor = policy.startAt ?? policy.lastSlot
      if (anchor === undefined) continue
      const slot = anchor + Math.floor((at - anchor) / policy.everyMs) * policy.everyMs
      if (slot > at) continue
      if (policy.lastSlot !== undefined && slot <= policy.lastSlot) continue
      const dayKey = `${policy.id}\u0000${utcDay(at)}`
      const runsToday = this.dailyCounts.get(dayKey) ?? 0
      if (policy.quietHours !== undefined && inQuietHours(at, policy.quietHours)) {
        this.policies.set(policy.id, { ...policy, lastSlot: slot })
        continue
      }
      if (runsToday >= policy.maxRunsPerDay) {
        this.policies.set(policy.id, { ...policy, lastSlot: slot })
        continue
      }
      const claimed = await this.ledger.claim(`proactive:${policy.id}:${slot}`)
      this.policies.set(policy.id, { ...policy, lastSlot: slot })
      if (!claimed) continue
      this.dailyCounts.set(dayKey, runsToday + 1)
      fires.push({ policy: { ...policy, lastSlot: slot }, slot })
    }
    return fires
  }

  /**
   * Optional long-running loop for the desktop process. `tick` remains the
   * tested unit; the loop only calls it on an interval.
   */
  start(options: {
    readonly onFire: (fire: ProactiveFire) => Promise<void>
    readonly onError?: (error: unknown) => void
    readonly intervalMs?: number
  }): void {
    requireFlag(this.flags, 'alwaysOn')
    if (this.timer !== undefined) throw new AutomationError('already_exists', 'The always-on loop is already running')
    const intervalMs = options.intervalMs ?? 30_000
    if (!Number.isInteger(intervalMs) || intervalMs < 1_000) invalid('intervalMs must be at least 1000')
    this.timer = setInterval(() => {
      void (async (): Promise<void> => {
        try {
          for (const fire of await this.tick()) await options.onFire(fire)
        } catch (error) {
          options.onError?.(error)
        }
      })()
    }, intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  isRunning(): boolean {
    return this.timer !== undefined
  }
}
