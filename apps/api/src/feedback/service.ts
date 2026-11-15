import { createHash, timingSafeEqual } from 'node:crypto'
import { rateLimited, unauthorized } from '../http/errors.js'
import type { RateLimitRule, RateLimiter } from '../http/rate-limit.js'
import {
  isHoneypotFilled,
  parseFeedbackInput,
  parseRemovalInput,
  parseWaitlistInput,
  toCsv,
} from './input.js'
import type { FeedbackStore } from './store.js'

export interface FeedbackServiceDeps {
  readonly store: FeedbackStore
  /** Admin CSV token from the environment; `null` means the export is closed. */
  readonly adminToken: string | null
  readonly now: () => number
  readonly newId: () => string
  readonly limiter: RateLimiter
}

/** Short windows are enough for a public form; counters are process-local. */
const RULES: Readonly<Record<'feedback' | 'waitlist' | 'remove' | 'export', RateLimitRule>> = {
  feedback: { limit: 5, windowMs: 10 * 60 * 1000 },
  waitlist: { limit: 5, windowMs: 10 * 60 * 1000 },
  remove: { limit: 5, windowMs: 10 * 60 * 1000 },
  export: { limit: 30, windowMs: 60 * 1000 },
}

export interface FeedbackAccepted {
  readonly status: 'received'
}

export interface WaitlistAccepted {
  readonly status: 'joined' | 'already_joined'
}

export interface RemovalAccepted {
  readonly status: 'ok'
}

export class FeedbackService {
  private readonly deps: FeedbackServiceDeps

  constructor(deps: FeedbackServiceDeps) {
    this.deps = deps
  }

  async submitFeedback(body: unknown, ip: string | null): Promise<FeedbackAccepted> {
    this.take('feedback', ip)
    if (isHoneypotFilled(body)) return { status: 'received' }

    const input = parseFeedbackInput(body)
    await this.deps.store.addFeedback({
      id: this.deps.newId(),
      category: input.category,
      message: input.message,
      email: input.email,
      appVersion: input.appVersion,
      createdAt: this.deps.now(),
    })
    return { status: 'received' }
  }

  async joinWaitlist(body: unknown, ip: string | null): Promise<WaitlistAccepted> {
    this.take('waitlist', ip)
    if (isHoneypotFilled(body)) return { status: 'joined' }

    const input = parseWaitlistInput(body)
    const added = await this.deps.store.addWaitlist({
      id: this.deps.newId(),
      email: input.email,
      note: input.note,
      createdAt: this.deps.now(),
    })
    return { status: added ? 'joined' : 'already_joined' }
  }

  /**
   * Always answers `ok`. The response must not reveal whether an address was on
   * the list, so the UI can say "if that address was on the list, it is gone".
   */
  async removeFromWaitlist(body: unknown, ip: string | null): Promise<RemovalAccepted> {
    this.take('remove', ip)
    if (isHoneypotFilled(body)) return { status: 'ok' }

    const input = parseRemovalInput(body)
    await this.deps.store.removeWaitlist(input.email)
    return { status: 'ok' }
  }

  async feedbackCsv(authorization: string | null, ip: string | null): Promise<string> {
    this.requireAdmin(authorization)
    this.take('export', ip)

    const records = await this.deps.store.listFeedback()
    return toCsv(
      ['id', 'category', 'message', 'email', 'app_version', 'created_at'],
      records.map((record) => [
        record.id,
        record.category,
        record.message,
        record.email,
        record.appVersion,
        new Date(record.createdAt).toISOString(),
      ]),
    )
  }

  async waitlistCsv(authorization: string | null, ip: string | null): Promise<string> {
    this.requireAdmin(authorization)
    this.take('export', ip)

    const records = await this.deps.store.listWaitlist()
    return toCsv(
      ['id', 'email', 'note', 'created_at'],
      records.map((record) => [
        record.id,
        record.email,
        record.note,
        new Date(record.createdAt).toISOString(),
      ]),
    )
  }

  private take(bucket: keyof typeof RULES, ip: string | null): void {
    const decision = this.deps.limiter.take(`${bucket}:${ip ?? 'unknown'}`, RULES[bucket])
    if (!decision.allowed) throw rateLimited(decision.retryAfterMs)
  }

  private requireAdmin(authorization: string | null): void {
    const expected = this.deps.adminToken
    if (expected === null || expected.trim() === '') throw unauthorized()

    const match = /^Bearer\s+(.+)$/i.exec((authorization ?? '').trim())
    const supplied = match?.[1]?.trim() ?? ''
    if (supplied === '') throw unauthorized()

    // Hash both sides into fixed-length buffers before comparing, so the token
    // length cannot be inferred from timing.
    const given = createHash('sha256').update(supplied).digest()
    const wanted = createHash('sha256').update(expected).digest()
    if (!timingSafeEqual(given, wanted)) throw unauthorized()
  }
}
