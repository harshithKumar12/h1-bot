/**
 * Process-local fixed-window rate limiter.
 *
 * Deliberately in memory: the counters protect a short-lived secret, so losing
 * them on restart is harmless. With several API instances each one enforces its
 * own window (an attacker gets `limit × instances`), which is the tradeoff for
 * not adding a contract table. Recorded in `docs/PROGRESS.md`.
 */
export interface RateLimitRule {
  readonly limit: number
  /** Window length in milliseconds. */
  readonly windowMs: number
}

export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterMs: number }

/** Hard cap on tracked keys so a spray from many IPs cannot grow memory forever. */
const MAX_BUCKETS = 10_000

interface Bucket {
  count: number
  resetAt: number
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** Counts this call and reports whether it is inside the limit. */
  take(key: string, rule: RateLimitRule): RateLimitDecision {
    const now = this.now()
    this.prune(now)
    return this.record(key, rule, now)
  }

  /** Reports whether `key` is still allowed without counting a new attempt. */
  check(key: string, rule: RateLimitRule): RateLimitDecision {
    const now = this.now()
    this.prune(now)
    const bucket = this.buckets.get(key)
    if (bucket === undefined || now >= bucket.resetAt || bucket.count < rule.limit) return { allowed: true }
    return { allowed: false, retryAfterMs: Math.max(1, bucket.resetAt - now) }
  }

  /** Adds one hit; used after an attempt that should count (e.g. a failure). */
  hit(key: string, rule: RateLimitRule): void {
    const now = this.now()
    this.prune(now)
    this.record(key, rule, now)
  }

  /** Forgets a key, so a success clears past failures. */
  reset(key: string): void {
    this.buckets.delete(key)
  }

  private record(key: string, rule: RateLimitRule, now: number): RateLimitDecision {
    const bucket = this.buckets.get(key)
    if (bucket === undefined || now >= bucket.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs })
      return { allowed: true }
    }
    if (bucket.count >= rule.limit) return { allowed: false, retryAfterMs: Math.max(1, bucket.resetAt - now) }
    bucket.count += 1
    return { allowed: true }
  }

  private prune(now: number): void {
    if (this.buckets.size < MAX_BUCKETS) return
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key)
    }
    // Still full of live windows: evict oldest-inserted keys. They were created
    // first, so they are the closest to expiring.
    for (const key of this.buckets.keys()) {
      if (this.buckets.size < MAX_BUCKETS) break
      this.buckets.delete(key)
    }
  }
}
