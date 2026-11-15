import type {
  MemoryEntry,
  MemoryPort,
  MemoryQuery,
  MemoryScope,
  MemoryWrite,
} from '../index.js'

export interface InMemoryMemoryOptions {
  readonly now?: () => number
}

function scopeKey(scope: MemoryScope, scopeId: string): string {
  return `${scope}:${scopeId}`
}

function entryKey(scope: MemoryScope, scopeId: string, key: string): string {
  return `${scopeKey(scope, scopeId)}:${key}`
}

function matchesText(entry: MemoryEntry, text: string): boolean {
  return (
    entry.key.toLowerCase().includes(text) ||
    entry.tags.some((tag) => tag.toLowerCase().includes(text)) ||
    JSON.stringify(entry.value).toLowerCase().includes(text)
  )
}

/**
 * Contract mock (M1). `remember` upserts on `(scope, scopeId, key)` and keeps
 * the original id and `createdAt`; `recall` hides expired entries by default.
 */
export class InMemoryMemory implements MemoryPort {
  private readonly now: () => number
  private readonly entries = new Map<string, MemoryEntry>()
  private readonly byKey = new Map<string, string>()
  private sequence = 0

  constructor(options: InMemoryMemoryOptions = {}) {
    this.now = options.now ?? Date.now
  }

  async remember(write: MemoryWrite): Promise<MemoryEntry> {
    if (write.key.trim().length === 0) throw new Error('memory_key_required')
    const at = this.now()
    const key = entryKey(write.scope, write.scopeId, write.key)
    const existingId = this.byKey.get(key)
    const existing = existingId === undefined ? undefined : this.entries.get(existingId)
    const entry: MemoryEntry = {
      id: existing?.id ?? `mem_${(this.sequence += 1)}`,
      scope: write.scope,
      scopeId: write.scopeId,
      key: write.key,
      value: write.value,
      tags: [...(write.tags ?? [])],
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      expiresAt: write.ttlMs === undefined ? undefined : at + write.ttlMs,
    }
    this.entries.set(entry.id, entry)
    this.byKey.set(key, entry.id)
    return entry
  }

  async recall(query: MemoryQuery = {}): Promise<readonly MemoryEntry[]> {
    const at = this.now()
    const text = query.text?.trim().toLowerCase()
    const tags = query.tags ?? []
    const items = [...this.entries.values()]
      .filter((entry) => query.scope === undefined || entry.scope === query.scope)
      .filter((entry) => query.scopeId === undefined || entry.scopeId === query.scopeId)
      .filter(
        (entry) =>
          query.includeExpired === true ||
          entry.expiresAt === undefined ||
          entry.expiresAt > at,
      )
      .filter((entry) => text === undefined || matchesText(entry, text))
      .filter((entry) => tags.every((tag) => entry.tags.includes(tag)))
    return query.limit === undefined ? items : items.slice(0, Math.max(0, query.limit))
  }

  async forget(id: string): Promise<boolean> {
    const entry = this.entries.get(id)
    if (entry === undefined) return false
    this.entries.delete(id)
    this.byKey.delete(entryKey(entry.scope, entry.scopeId, entry.key))
    return true
  }

  async forgetScope(scope: MemoryScope, scopeId: string): Promise<number> {
    let removed = 0
    for (const entry of this.entries.values()) {
      if (entry.scope === scope && entry.scopeId === scopeId) {
        this.entries.delete(entry.id)
        this.byKey.delete(entryKey(entry.scope, entry.scopeId, entry.key))
        removed += 1
      }
    }
    return removed
  }
}
