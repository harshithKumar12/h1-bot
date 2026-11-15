import type { Statement } from 'bun:sqlite'
import type { RuntimeDatabase } from '@h1bot/runtime'
import type {
  CursorStore,
  DedupeStore,
  NudgeAction,
  NudgePriority,
  NudgeRecord,
  NudgeStatus,
  NudgeStore,
} from '../../connectors/src/index.js'

interface NudgeRow {
  readonly id: string
  readonly connector_id: string
  readonly rule_id: string
  readonly dedupe_key: string
  readonly priority: string
  readonly title: string
  readonly body: string
  readonly status: string
  readonly source_item_ids: string
  readonly action: string | null
  readonly created_at: number
  readonly notified_at: number | null
  readonly read_at: number | null
  readonly dismissed_at: number | null
  readonly decided_at: number | null
  readonly decided_by: string | null
}

type Param = string | number | null

const NUDGE_COLUMNS = `id, connector_id, rule_id, dedupe_key, priority, title, body, status,
  source_item_ids, action, created_at, notified_at, read_at, dismissed_at, decided_at, decided_by`

/**
 * One statement, used once, then finalised. Bun's `close()` does not release a
 * prepared statement's file handle on Windows (see `settings.ts`), so a pinned
 * statement would keep the runtime's database file locked after shutdown.
 */
function withStatement<T>(db: RuntimeDatabase, sql: string, use: (statement: Statement) => T): T {
  const statement = db.raw.prepare(sql)
  try {
    return use(statement)
  } finally {
    statement.finalize()
  }
}

function runSql(db: RuntimeDatabase, sql: string, params: readonly Param[]): number {
  return withStatement(db, sql, (statement) => statement.run(...params).changes)
}

function getSql<T>(db: RuntimeDatabase, sql: string, params: readonly Param[]): T | undefined {
  return withStatement(db, sql, (statement) => statement.get(...params) as T | undefined)
}

function allSql<T>(db: RuntimeDatabase, sql: string, params: readonly Param[]): T[] {
  return withStatement(db, sql, (statement) => statement.all(...params) as T[])
}

function parseStringArray(value: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function parseAction(value: string | null): NudgeAction | undefined {
  if (value === null) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' ? (parsed as NudgeAction) : undefined
  } catch {
    return undefined
  }
}

function toRecord(row: NudgeRow): NudgeRecord {
  const action = parseAction(row.action)
  return {
    id: row.id,
    connectorId: row.connector_id,
    ruleId: row.rule_id,
    dedupeKey: row.dedupe_key,
    priority: row.priority as NudgePriority,
    title: row.title,
    body: row.body,
    status: row.status as NudgeStatus,
    sourceItemIds: parseStringArray(row.source_item_ids),
    createdAt: row.created_at,
    ...(action === undefined ? {} : { action }),
    ...(row.notified_at === null ? {} : { notifiedAt: row.notified_at }),
    ...(row.read_at === null ? {} : { readAt: row.read_at }),
    ...(row.dismissed_at === null ? {} : { dismissedAt: row.dismissed_at }),
    ...(row.decided_at === null ? {} : { decidedAt: row.decided_at }),
    ...(row.decided_by === null ? {} : { decidedBy: row.decided_by }),
  }
}

/**
 * SQLite-backed `NudgeStore` (FB9). The runtime owns the database and the
 * forward-only migrations (0012); this adapter only reads and writes the
 * `connector_*` tables through the synchronous handle, so an inbox item exists
 * before any delivery is attempted and survives a restart.
 */
export class SqliteNudgeStore implements NudgeStore {
  constructor(private readonly db: RuntimeDatabase) {}

  save(record: NudgeRecord): void {
    runSql(
      this.db,
      `INSERT INTO connector_nudges (${NUDGE_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         notified_at = excluded.notified_at,
         read_at = excluded.read_at,
         dismissed_at = excluded.dismissed_at,
         decided_at = excluded.decided_at,
         decided_by = excluded.decided_by`,
      [
        record.id,
        record.connectorId,
        record.ruleId,
        record.dedupeKey,
        record.priority,
        record.title,
        record.body,
        record.status,
        JSON.stringify(record.sourceItemIds),
        record.action === undefined ? null : JSON.stringify(record.action),
        record.createdAt,
        record.notifiedAt ?? null,
        record.readAt ?? null,
        record.dismissedAt ?? null,
        record.decidedAt ?? null,
        record.decidedBy ?? null,
      ],
    )
  }

  remove(nudgeId: string): void {
    runSql(this.db, 'DELETE FROM connector_nudges WHERE id = ?', [nudgeId])
  }

  list(): readonly NudgeRecord[] {
    return allSql<NudgeRow>(
      this.db,
      `SELECT ${NUDGE_COLUMNS} FROM connector_nudges ORDER BY created_at ASC, id ASC`,
      [],
    ).map(toRecord)
  }
}

/**
 * SQLite-backed claim-once ledger. A key is claimed with its expiry; an expired
 * key becomes reusable, so the ledger stays bounded without losing a live claim
 * across a restart.
 */
export class SqliteConnectorDedupeStore implements DedupeStore {
  constructor(
    private readonly db: RuntimeDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  claim(key: string, expiresAt: number): boolean {
    return this.db.transaction(() => {
      runSql(this.db, 'DELETE FROM connector_dedupe WHERE key = ? AND expires_at <= ?', [
        key,
        this.now(),
      ])
      return (
        runSql(this.db, 'INSERT OR IGNORE INTO connector_dedupe (key, expires_at) VALUES (?, ?)', [
          key,
          expiresAt,
        ]) > 0
      )
    })
  }

  has(key: string): boolean {
    return (
      getSql<{ key: string }>(
        this.db,
        'SELECT key FROM connector_dedupe WHERE key = ? AND expires_at > ?',
        [key, this.now()],
      ) !== undefined
    )
  }

  prune(now: number): number {
    return runSql(this.db, 'DELETE FROM connector_dedupe WHERE expires_at <= ?', [now])
  }
}

/** SQLite-backed resume cursor, one row per connector. */
export class SqliteConnectorCursorStore implements CursorStore {
  constructor(
    private readonly db: RuntimeDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  get(connectorId: string): string | null {
    const row = getSql<{ cursor: string | null }>(
      this.db,
      'SELECT cursor FROM connector_cursors WHERE connector_id = ?',
      [connectorId],
    )
    return row?.cursor ?? null
  }

  set(connectorId: string, cursor: string | null): void {
    runSql(
      this.db,
      `INSERT INTO connector_cursors (connector_id, cursor, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(connector_id) DO UPDATE SET
         cursor = excluded.cursor,
         updated_at = excluded.updated_at`,
      [connectorId, cursor, this.now()],
    )
  }
}
