import { randomUUID } from 'node:crypto'
import {
  MEMORY_SCOPES,
  type MemoryEntry,
  type MemoryPort,
  type MemoryQuery,
  type MemoryScope,
  type MemoryWrite,
} from '@h1bot/contracts'
import type { Redactor } from '@h1bot/safety'
import type { SqlValue } from '../sqlite/database.js'

/**
 * Per-bot memory (M1/FB8): summaries, facts and learned workflows in the local
 * SQLite file. The feature is off unless the runtime is opened with the
 * `memory` feature flag, and each bot must opt in separately.
 *
 * Two invariants matter more than the API shape:
 * - a value is redacted through the shared S6 `Redactor` before it is measured
 *   or written, so a registered secret or a credential-shaped string never
 *   reaches SQLite;
 * - the per-scope byte budget is enforced on every write, including edits and
 *   automatic capture, so memory cannot grow without a bound.
 */

export const MEMORY_KINDS = ['summary', 'fact', 'workflow'] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]

export const MEMORY_STATUSES = ['proposed', 'confirmed', 'dismissed'] as const
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

export const DEFAULT_MEMORY_BUDGET_BYTES = 256 * 1024
export const DEFAULT_MEMORY_ENTRY_BYTES = 32 * 1024
export const DEFAULT_MEMORY_CONTEXT_BYTES = 4 * 1024
const MAX_QUERY_LIMIT = 500
const MAX_TAGS = 20
const MAX_TAG_LENGTH = 100
const MAX_KEY_LENGTH = 200

export type MemoryErrorCode =
  | 'memory_disabled'
  | 'memory_bot_disabled'
  | 'memory_budget_exceeded'
  | 'memory_entry_too_large'
  | 'memory_invalid_scope'
  | 'memory_invalid_kind'
  | 'memory_invalid_status'
  | 'memory_key_required'
  | 'memory_duplicate_key'
  | 'memory_invalid_ttl'
  | 'memory_not_found'

export class MemoryError extends Error {
  readonly code: MemoryErrorCode

  constructor(code: MemoryErrorCode, message: string) {
    super(message)
    this.name = 'MemoryError'
    this.code = code
  }
}

/** The small synchronous slice of the runtime database this store needs. */
export interface MemoryDatabase {
  run(sql: string, params?: readonly SqlValue[]): number
  /** Bun returns `null` for a missing row; the wrapper type allows both. */
  get<T>(sql: string, params?: readonly SqlValue[]): T | undefined | null
  all<T>(sql: string, params?: readonly SqlValue[]): T[]
  transaction<T>(fn: () => T): T
}

export interface MemoryServiceOptions {
  readonly db: MemoryDatabase
  readonly redactor: Redactor
  /** Explicit feature-flag decision from the runtime; false leaves memory inert. */
  readonly enabled: boolean
  readonly now?: () => number
  readonly budgetBytes?: number
  readonly maxEntryBytes?: number
  readonly contextBytes?: number
}

export interface StoredMemoryEntry extends MemoryEntry {
  readonly kind: MemoryKind
  readonly status?: MemoryStatus
  readonly bytes: number
}

export interface MemoryWriteInput extends MemoryWrite {
  readonly kind?: MemoryKind
  readonly status?: MemoryStatus
}

export interface MemoryUpdate {
  readonly key?: string
  readonly value?: unknown
  readonly tags?: readonly string[]
  /** `null` clears the expiry; omitted keeps it. A number is relative to now. */
  readonly ttlMs?: number | null
  readonly status?: MemoryStatus
}

export interface MemorySearchOptions extends MemoryQuery {
  readonly kind?: MemoryKind
  /** Restrict to these workflow statuses; omitted means every status subject to `includeDismissed`. */
  readonly statuses?: readonly MemoryStatus[]
  /** Defaults to every kind except dismissed workflow proposals. */
  readonly includeDismissed?: boolean
}

export interface MemoryUsage {
  readonly entries: number
  readonly bytes: number
  readonly budgetBytes: number
}

export interface MemoryExport {
  readonly version: 1
  readonly botId: string
  readonly exportedAt: number
  readonly usage: MemoryUsage
  readonly entries: readonly StoredMemoryEntry[]
}

export interface LearnedWorkflowTemplate {
  readonly version: 1
  readonly name: string
  readonly goal: string
  readonly instructions?: string
  readonly todos: readonly {
    readonly title: string
    readonly detail?: string
    readonly tools?: readonly string[]
  }[]
  readonly sourceTaskId: string
  readonly createdAt: number
}

export interface SuccessfulRunSummary {
  readonly taskId: string
  readonly botId: string
  readonly goal: string
  readonly instructions?: string
  readonly todos: readonly {
    readonly title: string
    readonly detail?: string
    readonly tools?: readonly string[]
  }[]
}

interface MemoryRow {
  readonly id: string
  readonly scope: string
  readonly scope_id: string
  readonly key: string
  readonly kind: string
  readonly value: string
  readonly tags: string
  readonly status: string | null
  readonly bytes: number
  readonly created_at: number
  readonly updated_at: number
  readonly expires_at: number | null
}

const SELECT_COLUMNS =
  'id, scope, scope_id, key, kind, value, tags, status, bytes, created_at, updated_at, expires_at'

function textBytes(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

/** `JSON.stringify(undefined)` is `undefined`; store an explicit JSON null. */
function serialise(value: unknown): string {
  return JSON.stringify(value) ?? 'null'
}

function isScope(value: string): value is MemoryScope {
  return (MEMORY_SCOPES as readonly string[]).includes(value)
}

function isKind(value: string): value is MemoryKind {
  return (MEMORY_KINDS as readonly string[]).includes(value)
}

function isStatus(value: string): value is MemoryStatus {
  return (MEMORY_STATUSES as readonly string[]).includes(value)
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === 'string') : []
  } catch {
    return []
  }
}

function parseValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}

/**
 * FTS5 syntax is a query language; user text is data. Keep only word tokens,
 * quote each one and ask for a prefix match, so quotes, dashes and `OR` are
 * searched literally instead of changing the query.
 */
export function toFtsQuery(text: string): string | null {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu)
  if (tokens === null || tokens.length === 0) return null
  return tokens
    .slice(0, 8)
    .map((token) => `"${token.replaceAll('"', '""')}"*`)
    .join(' AND ')
}

function entryKey(scope: string, scopeId: string, key: string): string {
  return `${scope}\u0000${scopeId}\u0000${key}`
}

function budgetKey(scope: string, scopeId: string): string {
  return `${scope}\u0000${scopeId}`
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1))}…`
}

export class MemoryService implements MemoryPort {
  private readonly db: MemoryDatabase
  private readonly redactor: Redactor
  private readonly enabled: boolean
  private readonly now: () => number
  readonly budgetBytes: number
  readonly maxEntryBytes: number
  readonly contextBytes: number

  constructor(options: MemoryServiceOptions) {
    this.db = options.db
    this.redactor = options.redactor
    this.enabled = options.enabled
    this.now = options.now ?? Date.now
    this.budgetBytes = Math.max(1024, options.budgetBytes ?? DEFAULT_MEMORY_BUDGET_BYTES)
    this.maxEntryBytes = Math.max(256, options.maxEntryBytes ?? DEFAULT_MEMORY_ENTRY_BYTES)
    this.contextBytes = Math.max(256, options.contextBytes ?? DEFAULT_MEMORY_CONTEXT_BYTES)
  }

  /** The feature flag as read by the runtime. */
  isEnabled(): boolean {
    return this.enabled
  }

  /**
   * Per-bot opt-in. A bot is off until the user turns it on; the setting lives
   * in the existing `settings` table so no bot-table column changes.
   */
  isBotEnabled(botId: string): boolean {
    if (!this.enabled || botId.trim() === '') return false
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      `memory.bot.${botId}`,
    ])
    return row?.value === '1'
  }

  setBotEnabled(botId: string, enabled: boolean): void {
    this.ensureEnabled()
    if (botId.trim() === '') throw new MemoryError('memory_key_required', 'A bot id is required')
    if (!enabled) {
      this.db.run('DELETE FROM settings WHERE key = ?', [`memory.bot.${botId}`])
      return
    }
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [`memory.bot.${botId}`, this.now()],
    )
  }

  async remember(write: MemoryWriteInput): Promise<StoredMemoryEntry> {
    this.ensureEnabled()
    return this.writeEntry(write)
  }

  async recall(query: MemoryQuery = {}): Promise<readonly MemoryEntry[]> {
    if (!this.enabled) return []
    return this.searchEntries({
      ...query,
      includeDismissed: true,
    })
  }

  /** Full-text search plus kind/status filters, newest first. */
  search(botId: string, query: MemorySearchOptions = {}): readonly StoredMemoryEntry[] {
    if (!this.enabled) return []
    return this.searchEntries({
      ...query,
      scope: 'bot',
      scopeId: botId,
    })
  }

  /** Everything the user may see for a bot, including pending proposals. */
  list(botId: string, options: { readonly kind?: MemoryKind } = {}): readonly StoredMemoryEntry[] {
    if (!this.enabled) return []
    return this.queryRows({
      scope: 'bot',
      scopeId: botId,
      includeExpired: true,
      includeDismissed: true,
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      limit: MAX_QUERY_LIMIT,
    })
  }

  get(id: string): StoredMemoryEntry | null {
    if (!this.enabled) return null
    const row = this.db.get<MemoryRow>(`SELECT ${SELECT_COLUMNS} FROM memory_entries WHERE id = ?`, [id])
    return row === undefined || row === null ? null : this.mapRow(row)
  }

  update(id: string, patch: MemoryUpdate): StoredMemoryEntry {
    this.ensureEnabled()
    const existing = this.get(id)
    if (existing === null) throw new MemoryError('memory_not_found', 'That memory entry does not exist')
    if (existing.scope === 'bot' && !this.isBotEnabled(existing.scopeId)) {
      throw new MemoryError('memory_bot_disabled', 'Memory is not enabled for this bot')
    }

    const key = patch.key === undefined ? existing.key : this.cleanKey(patch.key)
    const tags = patch.tags === undefined ? [...existing.tags] : this.cleanTags(patch.tags)
    const value = patch.value === undefined ? existing.value : this.redactor.redact(patch.value)
    const status =
      patch.status === undefined
        ? existing.status
        : existing.kind === 'workflow'
          ? this.cleanStatus(patch.status)
          : (() => {
              throw new MemoryError('memory_invalid_status', 'Only workflow entries have a status')
            })()
    const expiresAt =
      patch.ttlMs === undefined
        ? existing.expiresAt
        : patch.ttlMs === null
          ? undefined
          : this.expiryFor(patch.ttlMs)

    const entry = this.shape(existing.id, existing.scope, existing.scopeId, key, existing.kind, value, tags, status, expiresAt, existing.createdAt)
    this.assertBudget(entry, existing.bytes)
    this.assertEntrySize(entry)

    try {
      this.db.transaction(() => {
        this.db.run(
          `UPDATE memory_entries
           SET key = ?, value = ?, tags = ?, status = ?, bytes = ?, updated_at = ?, expires_at = ?
           WHERE id = ?`,
          [
            entry.key,
            serialise(entry.value),
            JSON.stringify(entry.tags),
            entry.status ?? null,
            entry.bytes,
            this.now(),
            entry.expiresAt ?? null,
            id,
          ],
        )
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE')) {
        throw new MemoryError('memory_duplicate_key', 'Another memory entry already uses that key')
      }
      throw error
    }
    return this.get(id) as StoredMemoryEntry
  }

  async forget(id: string): Promise<boolean> {
    this.ensureEnabled()
    return this.db.run('DELETE FROM memory_entries WHERE id = ?', [id]) > 0
  }

  async forgetScope(scope: MemoryScope, scopeId: string): Promise<number> {
    this.ensureEnabled()
    return this.db.run('DELETE FROM memory_entries WHERE scope = ? AND scope_id = ?', [scope, scopeId])
  }

  /**
   * Forget everything a bot owns: its own scope plus memory attached to that
   * bot's tasks. Deleted tasks do not orphan memory because the task rows stay
   * soft-deleted.
   */
  forgetBot(botId: string): number {
    this.ensureEnabled()
    return this.db.transaction(() =>
      this.db.run(
        `DELETE FROM memory_entries
         WHERE (scope = 'bot' AND scope_id = ?)
            OR (scope = 'task' AND scope_id IN (SELECT id FROM tasks WHERE bot_id = ?))`,
        [botId, botId],
      ),
    )
  }

  usage(botId: string): MemoryUsage {
    const row = this.db.get<{ entries: number; bytes: number }>(
      `SELECT COUNT(*) AS entries, COALESCE(SUM(bytes), 0) AS bytes
       FROM memory_entries WHERE scope = 'bot' AND scope_id = ?`,
      [botId],
    )
    return {
      entries: row?.entries ?? 0,
      bytes: row?.bytes ?? 0,
      budgetBytes: this.budgetBytes,
    }
  }

  exportBot(botId: string): MemoryExport {
    const entries = this.enabled
      ? this.db
          .all<MemoryRow>(
            `SELECT ${SELECT_COLUMNS} FROM memory_entries
             WHERE (scope = 'bot' AND scope_id = ?)
                OR (scope = 'task' AND scope_id IN (SELECT id FROM tasks WHERE bot_id = ?))
             ORDER BY updated_at DESC`,
            [botId, botId],
          )
          .map((row) => this.mapRow(row))
      : []
    return {
      version: 1,
      botId,
      exportedAt: this.now(),
      usage: this.usage(botId),
      entries,
    }
  }

  /**
   * Save a successful run as a summary plus a *proposed* workflow template. The
   * template is not used for anything until `confirmWorkflow` marks it confirmed.
   */
  recordSuccessfulRun(run: SuccessfulRunSummary): void {
    if (!this.isBotEnabled(run.botId)) return
    const summaryKey = `task:${run.taskId}`
    if (this.findByKey('bot', run.botId, summaryKey) === null) {
      this.writeEntry({
        scope: 'bot',
        scopeId: run.botId,
        key: summaryKey,
        kind: 'summary',
        value: {
          taskId: run.taskId,
          goal: run.goal,
          todos: run.todos.map((todo) => todo.title),
          completedAt: this.now(),
        },
        tags: ['summary', 'task'],
      })
    }
    if (run.todos.length === 0) return
    const workflowKey = `workflow:${run.taskId}`
    if (this.findByKey('bot', run.botId, workflowKey) !== null) return
    const template: LearnedWorkflowTemplate = {
      version: 1,
      name: truncate(run.goal.trim(), 80),
      goal: run.goal,
      ...(run.instructions === undefined ? {} : { instructions: run.instructions }),
      todos: run.todos.map((todo) => ({
        title: todo.title,
        ...(todo.detail === undefined ? {} : { detail: todo.detail }),
        ...(todo.tools === undefined ? {} : { tools: [...todo.tools] }),
      })),
      sourceTaskId: run.taskId,
      createdAt: this.now(),
    }
    this.writeEntry({
      scope: 'bot',
      scopeId: run.botId,
      key: workflowKey,
      kind: 'workflow',
      status: 'proposed',
      value: template,
      tags: ['workflow', 'learned'],
    })
  }

  listWorkflows(botId: string, status?: MemoryStatus): readonly StoredMemoryEntry[] {
    if (!this.enabled) return []
    return this.searchEntries({
      scope: 'bot',
      scopeId: botId,
      kind: 'workflow',
      ...(status === undefined ? { includeDismissed: true } : { statuses: [status] }),
      limit: MAX_QUERY_LIMIT,
    })
  }

  confirmWorkflow(botId: string, id: string): StoredMemoryEntry {
    return this.setWorkflowStatus(botId, id, 'confirmed')
  }

  dismissWorkflow(botId: string, id: string): StoredMemoryEntry {
    return this.setWorkflowStatus(botId, id, 'dismissed')
  }

  /**
   * The only call the context builder makes. Returns a bounded `<memory>`
   * block, or `''` when the feature is off, the bot has not opted in, or there
   * is nothing relevant. Proposed and dismissed workflows are never injected.
   */
  contextFor(botId: string, text: string, maxBytes = this.contextBytes): string {
    if (!this.isBotEnabled(botId)) return ''
    let entries = this.searchEntries({
      scope: 'bot',
      scopeId: botId,
      ...(text.trim() === '' ? {} : { text }),
      limit: 20,
    })
    if (entries.length === 0) {
      entries = this.searchEntries({ scope: 'bot', scopeId: botId, limit: 5 })
    }
    const lines: string[] = []
    let used = 0
    for (const entry of entries) {
      if (entry.kind === 'workflow' && entry.status !== 'confirmed') continue
      const serialised = truncate(serialise(entry.value), 500)
      const line = `- [${entry.kind}] ${entry.key}: ${serialised}`
      const bytes = textBytes(line) + 1
      if (used + bytes > maxBytes) break
      lines.push(line)
      used += bytes
    }
    if (lines.length === 0) return ''
    return `<memory>\n${lines.join('\n')}\n</memory>`
  }

  private setWorkflowStatus(botId: string, id: string, status: MemoryStatus): StoredMemoryEntry {
    this.ensureEnabled()
    const entry = this.get(id)
    if (
      entry === null ||
      entry.scope !== 'bot' ||
      entry.scopeId !== botId ||
      entry.kind !== 'workflow'
    ) {
      throw new MemoryError('memory_not_found', 'That workflow does not exist for this bot')
    }
    return this.update(id, { status })
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw new MemoryError('memory_disabled', 'Memory is not enabled in this build')
    }
  }

  private writeEntry(write: MemoryWriteInput): StoredMemoryEntry {
    if (!isScope(write.scope)) {
      throw new MemoryError('memory_invalid_scope', `Unknown memory scope: ${String(write.scope)}`)
    }
    if (write.scope === 'bot' && !this.isBotEnabled(write.scopeId)) {
      throw new MemoryError('memory_bot_disabled', 'Memory is not enabled for this bot')
    }
    const kind = write.kind ?? 'fact'
    if (!isKind(kind)) {
      throw new MemoryError('memory_invalid_kind', `Unknown memory kind: ${String(kind)}`)
    }
    const status =
      kind === 'workflow'
        ? this.cleanStatus(write.status ?? 'proposed')
        : write.status === undefined
          ? undefined
          : (() => {
              throw new MemoryError('memory_invalid_status', 'Only workflow entries have a status')
            })()
    const key = this.cleanKey(write.key)
    const tags = this.cleanTags(write.tags ?? [])
    const value = this.redactor.redact(write.value)
    const expiresAt = write.ttlMs === undefined ? undefined : this.expiryFor(write.ttlMs)
    const existing = this.findByKey(write.scope, write.scopeId, key)
    const createdAt = existing?.createdAt ?? this.now()
    const entry = this.shape(
      existing?.id ?? `mem_${randomUUID()}`,
      write.scope,
      write.scopeId,
      key,
      kind,
      value,
      tags,
      status,
      expiresAt,
      createdAt,
    )
    this.assertBudget(entry, existing?.bytes ?? 0)
    this.assertEntrySize(entry)

    try {
      this.db.transaction(() => {
        if (existing === null) {
          this.db.run(
            `INSERT INTO memory_entries
               (id, scope, scope_id, key, kind, value, tags, status, bytes, created_at, updated_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              entry.id,
              entry.scope,
              entry.scopeId,
              entry.key,
              entry.kind,
              serialise(entry.value),
              JSON.stringify(entry.tags),
              entry.status ?? null,
              entry.bytes,
              entry.createdAt,
              this.now(),
              entry.expiresAt ?? null,
            ],
          )
        } else {
          this.db.run(
            `UPDATE memory_entries
             SET value = ?, tags = ?, status = ?, bytes = ?, updated_at = ?, expires_at = ?
             WHERE id = ?`,
            [
              serialise(entry.value),
              JSON.stringify(entry.tags),
              entry.status ?? null,
              entry.bytes,
              this.now(),
              entry.expiresAt ?? null,
              entry.id,
            ],
          )
        }
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE')) {
        throw new MemoryError('memory_duplicate_key', 'Another memory entry already uses that key')
      }
      throw error
    }
    return this.get(entry.id) as StoredMemoryEntry
  }

  private shape(
    id: string,
    scope: MemoryScope,
    scopeId: string,
    key: string,
    kind: MemoryKind,
    value: unknown,
    tags: readonly string[],
    status: MemoryStatus | undefined,
    expiresAt: number | undefined,
    createdAt: number,
  ): StoredMemoryEntry {
    const serialised = serialise(value)
    const bytes = textBytes(key) + textBytes(serialised) + tags.reduce((sum, tag) => sum + textBytes(tag), 0)
    return {
      id,
      scope,
      scopeId,
      key,
      kind,
      value,
      tags: [...tags],
      ...(status === undefined ? {} : { status }),
      bytes,
      createdAt,
      updatedAt: this.now(),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    }
  }

  private findByKey(scope: MemoryScope, scopeId: string, key: string): StoredMemoryEntry | null {
    const row = this.db.get<MemoryRow>(
      `SELECT ${SELECT_COLUMNS} FROM memory_entries WHERE scope = ? AND scope_id = ? AND key = ?`,
      [scope, scopeId, key],
    )
    return row === undefined || row === null ? null : this.mapRow(row)
  }

  private searchEntries(query: MemorySearchOptions): StoredMemoryEntry[] {
    return this.queryRows(query)
  }

  private queryRows(query: MemorySearchOptions): StoredMemoryEntry[] {
    const conditions: string[] = []
    const params: SqlValue[] = []
    if (query.scope !== undefined) {
      conditions.push('m.scope = ?')
      params.push(query.scope)
    }
    if (query.scopeId !== undefined) {
      conditions.push('m.scope_id = ?')
      params.push(query.scopeId)
    }
    if (query.kind !== undefined) {
      conditions.push('m.kind = ?')
      params.push(query.kind)
    }
    if (query.includeExpired !== true) {
      conditions.push('(m.expires_at IS NULL OR m.expires_at > ?)')
      params.push(this.now())
    }
    if (query.includeDismissed !== true && (query.statuses === undefined || query.statuses.length === 0)) {
      conditions.push("(m.status IS NULL OR m.status != 'dismissed')")
    }
    if (query.statuses !== undefined && query.statuses.length > 0) {
      conditions.push(`m.status IN (${query.statuses.map(() => '?').join(', ')})`)
      params.push(...query.statuses)
    }
    const fts = query.text === undefined ? null : toFtsQuery(query.text)
    if (fts !== null) {
      conditions.push('memory_entries_fts MATCH ?')
      params.push(fts)
    }
    const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_QUERY_LIMIT)
    const from =
      fts === null
        ? 'FROM memory_entries m'
        : 'FROM memory_entries m JOIN memory_entries_fts ON memory_entries_fts.rowid = m.rowid'
    const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
    const rows = this.db.all<MemoryRow>(
      `SELECT ${SELECT_COLUMNS.split(', ').map((column) => `m.${column}`).join(', ')}
       ${from} ${where}
       ORDER BY m.updated_at DESC
       LIMIT ?`,
      [...params, Math.min(MAX_QUERY_LIMIT, limit * 4)],
    )
    const wantedTags = query.tags ?? []
    const entries: StoredMemoryEntry[] = []
    for (const row of rows) {
      const entry = this.mapRow(row)
      if (wantedTags.length > 0 && !wantedTags.every((tag) => entry.tags.includes(tag))) continue
      entries.push(entry)
      if (entries.length >= limit) break
    }
    return entries
  }

  private mapRow(row: MemoryRow): StoredMemoryEntry {
    return {
      id: row.id,
      scope: row.scope as MemoryScope,
      scopeId: row.scope_id,
      key: row.key,
      kind: isKind(row.kind) ? row.kind : 'fact',
      value: parseValue(row.value),
      tags: parseTags(row.tags),
      ...(row.status === null || !isStatus(row.status) ? {} : { status: row.status }),
      bytes: row.bytes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    }
  }

  private cleanKey(raw: string): string {
    const key = this.redactor.redactText(String(raw)).trim()
    if (key === '') throw new MemoryError('memory_key_required', 'A memory key is required')
    if (key.length > MAX_KEY_LENGTH) {
      throw new MemoryError('memory_key_required', `A memory key may be at most ${MAX_KEY_LENGTH} characters`)
    }
    return key
  }

  private cleanTags(raw: readonly string[]): string[] {
    if (raw.length > MAX_TAGS) {
      throw new MemoryError('memory_entry_too_large', `A memory entry may have at most ${MAX_TAGS} tags`)
    }
    return raw.map((tag) => {
      const clean = this.redactor.redactText(String(tag)).trim()
      if (clean === '') throw new MemoryError('memory_entry_too_large', 'A memory tag may not be empty')
      if (clean.length > MAX_TAG_LENGTH) {
        throw new MemoryError('memory_entry_too_large', `A memory tag may be at most ${MAX_TAG_LENGTH} characters`)
      }
      return clean
    })
  }

  private cleanStatus(status: MemoryStatus): MemoryStatus {
    if (!isStatus(status)) {
      throw new MemoryError('memory_invalid_status', `Unknown memory status: ${String(status)}`)
    }
    return status
  }

  private expiryFor(ttlMs: number): number {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new MemoryError('memory_invalid_ttl', 'A memory lifetime must be a positive number of milliseconds')
    }
    return this.now() + Math.trunc(ttlMs)
  }

  private assertEntrySize(entry: StoredMemoryEntry): void {
    if (entry.bytes > this.maxEntryBytes) {
      throw new MemoryError(
        'memory_entry_too_large',
        `A memory entry may be at most ${this.maxEntryBytes} bytes (got ${entry.bytes})`,
      )
    }
  }

  private assertBudget(entry: StoredMemoryEntry, previousBytes: number): void {
    const row = this.db.get<{ bytes: number }>(
      'SELECT COALESCE(SUM(bytes), 0) AS bytes FROM memory_entries WHERE scope = ? AND scope_id = ?',
      [entry.scope, entry.scopeId],
    )
    const used = (row?.bytes ?? 0) - previousBytes + entry.bytes
    if (used > this.budgetBytes) {
      throw new MemoryError(
        'memory_budget_exceeded',
        `Memory for this scope is full (${used} of ${this.budgetBytes} bytes). Forget an entry first.`,
      )
    }
  }
}
