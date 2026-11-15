export const DEFAULT_DEDUPE_TTL_MS = 7 * 24 * 60 * 60 * 1_000

/**
 * Claim-once ledger for nudge keys. `claim` is the only mutator: the first
 * caller wins and every later caller (another poll, a restart replay) is a
 * duplicate. Entries expire so the ledger stays bounded.
 */
export interface DedupeStore {
  claim(key: string, expiresAt: number): boolean | Promise<boolean>
  has(key: string): boolean | Promise<boolean>
  /** Drop expired entries; returns how many were removed. */
  prune(now: number): number | Promise<number>
}

export class InMemoryDedupeStore implements DedupeStore {
  private readonly entries = new Map<string, number>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  claim(key: string, expiresAt: number): boolean {
    const existing = this.entries.get(key)
    if (existing !== undefined && existing > this.now()) return false
    this.entries.set(key, expiresAt)
    return true
  }

  has(key: string): boolean {
    const existing = this.entries.get(key)
    return existing !== undefined && existing > this.now()
  }

  prune(now: number): number {
    let removed = 0
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= now) {
        this.entries.delete(key)
        removed += 1
      }
    }
    return removed
  }
}
