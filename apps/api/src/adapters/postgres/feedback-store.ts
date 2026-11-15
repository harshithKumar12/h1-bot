import type { FeedbackRecord, WaitlistRecord } from '../../feedback/store.js'

/**
 * Minimal query surface shared by `pg.Pool` and PGlite, so the adapter can be
 * exercised against embedded Postgres without a server.
 */
export interface FeedbackSqlClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>
}

function str(value: unknown): string {
  return String(value)
}

function strOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function num(value: unknown): number {
  return Number(value)
}

function mapFeedback(row: Record<string, unknown>): FeedbackRecord {
  return {
    id: str(row.id),
    category: str(row.category) as FeedbackRecord['category'],
    message: str(row.message),
    email: strOrNull(row.email),
    appVersion: strOrNull(row.app_version),
    createdAt: num(row.created_at),
  }
}

function mapWaitlist(row: Record<string, unknown>): WaitlistRecord {
  return {
    id: str(row.id),
    email: str(row.email),
    note: strOrNull(row.note),
    createdAt: num(row.created_at),
  }
}

/** Postgres adapter for the feedback/waitlist tables (migration 004). */
export class PostgresFeedbackStore {
  private readonly db: FeedbackSqlClient

  constructor(db: FeedbackSqlClient) {
    this.db = db
  }

  async addFeedback(record: FeedbackRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO feedback (id, category, message, email, app_version, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [record.id, record.category, record.message, record.email, record.appVersion, record.createdAt],
    )
  }

  async addWaitlist(record: WaitlistRecord): Promise<boolean> {
    const result = await this.db.query(
      `INSERT INTO waitlist (id, email, note, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING`,
      [record.id, record.email, record.note, record.createdAt],
    )
    return (result.rowCount ?? 0) > 0
  }

  async removeWaitlist(email: string): Promise<boolean> {
    const result = await this.db.query('DELETE FROM waitlist WHERE email = $1', [email])
    return (result.rowCount ?? 0) > 0
  }

  async listFeedback(): Promise<FeedbackRecord[]> {
    const { rows } = await this.db.query('SELECT * FROM feedback ORDER BY created_at DESC')
    return rows.map(mapFeedback)
  }

  async listWaitlist(): Promise<WaitlistRecord[]> {
    const { rows } = await this.db.query('SELECT * FROM waitlist ORDER BY created_at DESC')
    return rows.map(mapWaitlist)
  }
}
