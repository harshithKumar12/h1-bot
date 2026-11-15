/**
 * Feedback and waitlist persistence (S11).
 *
 * Kept out of `ApiStore` on purpose: these rows have no account, no session and
 * no billing relationship, and the public endpoints must keep working when the
 * account tables change. `PostgresFeedbackStore` is the production adapter;
 * `MemoryFeedbackStore` is used by tests and by `createApi` when no store is
 * injected.
 */

export const FEEDBACK_CATEGORIES = ['bug', 'idea', 'praise', 'other'] as const
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]

export interface FeedbackRecord {
  readonly id: string
  readonly category: FeedbackCategory
  readonly message: string
  readonly email: string | null
  readonly appVersion: string | null
  readonly createdAt: number
}

export interface WaitlistRecord {
  readonly id: string
  readonly email: string
  readonly note: string | null
  readonly createdAt: number
}

export interface FeedbackStore {
  addFeedback(record: FeedbackRecord): Promise<void>
  /** Returns false when the normalised email is already on the list. */
  addWaitlist(record: WaitlistRecord): Promise<boolean>
  /** Returns false when the address was not on the list. */
  removeWaitlist(email: string): Promise<boolean>
  listFeedback(): Promise<FeedbackRecord[]>
  listWaitlist(): Promise<WaitlistRecord[]>
}

/** In-memory adapter. Sorted newest-first like the SQL adapter. */
export class MemoryFeedbackStore implements FeedbackStore {
  private readonly feedback: FeedbackRecord[] = []
  private readonly waitlist = new Map<string, WaitlistRecord>()

  async addFeedback(record: FeedbackRecord): Promise<void> {
    this.feedback.push(record)
  }

  async addWaitlist(record: WaitlistRecord): Promise<boolean> {
    if (this.waitlist.has(record.email)) return false
    this.waitlist.set(record.email, record)
    return true
  }

  async removeWaitlist(email: string): Promise<boolean> {
    return this.waitlist.delete(email)
  }

  async listFeedback(): Promise<FeedbackRecord[]> {
    return this.feedback.toSorted((a, b) => b.createdAt - a.createdAt)
  }

  async listWaitlist(): Promise<WaitlistRecord[]> {
    return [...this.waitlist.values()].toSorted((a, b) => b.createdAt - a.createdAt)
  }
}
