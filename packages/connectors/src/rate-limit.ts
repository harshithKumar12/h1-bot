import type { RateLimitPolicy } from './scopes.js'

export interface RateLimitVerdict {
  readonly allowed: boolean
  /** When refused, the earliest ms from now the next call may be attempted. */
  readonly retryAfterMs: number
}

interface Bucket {
  windowStart: number
  calls: number
  lastCallAt: number
  windowMs: number
  minIntervalMs: number
  maxCalls: number
}

/**
 * Fixed-window limiter with a minimum gap, keyed per connector.
 *
 * It is process-local on purpose: the loop runs in the desktop process, so this
 * bounds how often *this* process calls an outside system. A second process
 * would have its own counters, exactly like the control plane's per-IP limits.
 */
export class ConnectorRateLimiter {
  private readonly now: () => number
  private readonly buckets = new Map<string, Bucket>()

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  take(key: string, policy: RateLimitPolicy): RateLimitVerdict {
    const now = this.now()
    const existing = this.buckets.get(key)
    const bucket: Bucket =
      existing === undefined ||
      now - existing.windowStart >= existing.windowMs ||
      existing.maxCalls !== policy.calls
        ? {
            windowStart: now,
            calls: 0,
            lastCallAt: Number.NEGATIVE_INFINITY,
            windowMs: policy.windowMs,
            minIntervalMs: policy.minIntervalMs,
            maxCalls: policy.calls,
          }
        : existing

    if (now - bucket.lastCallAt < bucket.minIntervalMs) {
      this.buckets.set(key, bucket)
      return { allowed: false, retryAfterMs: bucket.minIntervalMs - (now - bucket.lastCallAt) }
    }
    if (bucket.calls >= bucket.maxCalls) {
      this.buckets.set(key, bucket)
      return { allowed: false, retryAfterMs: bucket.windowStart + bucket.windowMs - now }
    }

    bucket.calls += 1
    bucket.lastCallAt = now
    this.buckets.set(key, bucket)
    return { allowed: true, retryAfterMs: 0 }
  }

  /** Observe without spending a call. */
  peek(key: string, policy: RateLimitPolicy): RateLimitVerdict {
    const now = this.now()
    const bucket = this.buckets.get(key)
    if (bucket === undefined || now - bucket.windowStart >= policy.windowMs) {
      return { allowed: true, retryAfterMs: 0 }
    }
    if (now - bucket.lastCallAt < bucket.minIntervalMs) {
      return { allowed: false, retryAfterMs: bucket.minIntervalMs - (now - bucket.lastCallAt) }
    }
    if (bucket.calls >= policy.calls) {
      return { allowed: false, retryAfterMs: bucket.windowStart + bucket.windowMs - now }
    }
    return { allowed: true, retryAfterMs: 0 }
  }
}
