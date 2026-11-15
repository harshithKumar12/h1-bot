/**
 * Persistent memory (M1). Scoped facts a bot may recall across tasks: account
 * preferences, bot instructions, task notes or thread context. Values are JSON
 * and must never contain a secret; credentials live in the OS credential store
 * behind `SecretsPort`.
 */
export const MEMORY_SCOPES = ['account', 'bot', 'task', 'thread'] as const
export type MemoryScope = (typeof MEMORY_SCOPES)[number]

export interface MemoryEntry {
  readonly id: string
  readonly scope: MemoryScope
  readonly scopeId: string
  /** Stable lookup key within its scope, e.g. `tone` or `last-export-dir`. */
  readonly key: string
  readonly value: unknown
  readonly tags: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt?: number
}

export interface MemoryWrite {
  readonly scope: MemoryScope
  readonly scopeId: string
  readonly key: string
  readonly value: unknown
  readonly tags?: readonly string[]
  /** Relative lifetime from `now`; omitted means it does not expire. */
  readonly ttlMs?: number
}

export interface MemoryQuery {
  readonly scope?: MemoryScope
  readonly scopeId?: string
  /** Case-insensitive match over key, tags and the serialised value. */
  readonly text?: string
  /** All tags must be present. */
  readonly tags?: readonly string[]
  readonly limit?: number
  readonly includeExpired?: boolean
}

/**
 * Scoped key/value memory with an upsert on `(scope, scopeId, key)`.
 *
 * `remember` replaces the value of an existing key and keeps its id; `recall`
 * hides expired entries unless asked; `forgetScope` is the deletion path the UI
 * uses when a bot or task is removed.
 */
export interface MemoryPort {
  remember(write: MemoryWrite): Promise<MemoryEntry>
  recall(query?: MemoryQuery): Promise<readonly MemoryEntry[]>
  forget(id: string): Promise<boolean>
  forgetScope(scope: MemoryScope, scopeId: string): Promise<number>
}
