import type { Pool, PoolClient } from 'pg'
import {
  AccountNotFoundError,
  DuplicateApprovalLinkError,
  DuplicateEmailError,
  type AccountProfilePatch,
  type AccountRecord,
  type ApiStore,
  type ApprovalAuditRecord,
  type ApprovalDecisionRecord,
  type ApprovalEmailSettingsRecord,
  type ApprovalLinkRecord,
  type ApprovalLinkRefresh,
  type ApprovalLinkStatus,
  type DeviceRecord,
  type EntitlementRecord,
  type PairingCodeRecord,
  type Platform,
  type SessionRecord,
  type StoreTransaction,
  type SubscriptionRecord,
  type WebhookEventInput,
} from '../../ports/store.js'

interface QueryResultLike {
  readonly rows: Array<Record<string, unknown>>
  readonly rowCount: number | null
}

function num(value: unknown): number {
  return Number(value)
}

function numOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

function str(value: unknown): string {
  return String(value)
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === '23505'
  )
}

function mapAccount(row: Record<string, unknown>): AccountRecord {
  return {
    id: str(row.id),
    email: str(row.email),
    name: str(row.name),
    passwordHash: str(row.password_hash),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  }
}

function mapSession(row: Record<string, unknown>): SessionRecord {
  return {
    id: str(row.id),
    accountId: str(row.account_id),
    refreshTokenHash: str(row.refresh_token_hash),
    createdAt: num(row.created_at),
    expiresAt: num(row.expires_at),
    revokedAt: numOrNull(row.revoked_at),
  }
}

function mapDevice(row: Record<string, unknown>): DeviceRecord {
  return {
    id: str(row.id),
    accountId: str(row.account_id),
    name: str(row.name),
    platform: row.platform === null ? null : (str(row.platform) as Platform),
    createdAt: num(row.created_at),
    lastSeenAt: numOrNull(row.last_seen_at),
    revokedAt: numOrNull(row.revoked_at),
  }
}

function mapEntitlement(row: Record<string, unknown>): EntitlementRecord {
  return {
    accountId: str(row.account_id),
    plan: str(row.plan) as EntitlementRecord['plan'],
    status: str(row.status) as EntitlementRecord['status'],
    botsUsed: num(row.bots_used),
    trialEndsAt: numOrNull(row.trial_ends_at),
    periodEndsAt: numOrNull(row.period_ends_at),
    updatedAt: num(row.updated_at),
  }
}

function mapSubscription(row: Record<string, unknown>): SubscriptionRecord {  return {
    id: str(row.id),
    accountId: str(row.account_id),
    plan: str(row.plan) as SubscriptionRecord['plan'],
    status: str(row.status) as SubscriptionRecord['status'],
    provider: str(row.provider),
    providerSubscriptionId: str(row.provider_subscription_id),
    currentPeriodEnd: num(row.current_period_end),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  }
}

function mapPairingCode(row: Record<string, unknown>): PairingCodeRecord {
  return {
    id: str(row.id),
    accountId: str(row.account_id),
    codeHash: str(row.code_hash),
    createdAt: num(row.created_at),
    expiresAt: num(row.expires_at),
    usedAt: numOrNull(row.used_at),
  }
}

function mapApprovalLink(row: Record<string, unknown>): ApprovalLinkRecord {
  const keyArgs = row.key_args
  return {
    id: str(row.id),
    accountId: str(row.account_id),
    installId: str(row.install_id),
    requestId: str(row.request_id),
    deviceId: str(row.device_id),
    tokenHash: str(row.token_hash),
    capability: str(row.capability),
    argsHash: str(row.args_hash),
    title: str(row.title),
    body: str(row.body),
    tool: row.tool === null || row.tool === undefined ? null : str(row.tool),
    keyArgs:
      keyArgs === null || keyArgs === undefined
        ? null
        : (keyArgs as Readonly<Record<string, string>>),
    riskSummary: row.risk_summary === null || row.risk_summary === undefined ? null : str(row.risk_summary),
    recipient: row.recipient === null || row.recipient === undefined ? null : str(row.recipient),
    status: str(row.status) as ApprovalLinkStatus,
    createdAt: num(row.created_at),
    expiresAt: num(row.expires_at),
    decidedAt: numOrNull(row.decided_at),
    decidedBy: row.decided_by === null || row.decided_by === undefined ? null : str(row.decided_by),
  }
}

function mapApprovalDecision(row: Record<string, unknown>): ApprovalDecisionRecord {
  return {
    id: str(row.id),
    linkId: str(row.link_id),
    accountId: str(row.account_id),
    installId: str(row.install_id),
    requestId: str(row.request_id),
    envelope: (row.envelope ?? {}) as Readonly<Record<string, unknown>>,
    nonce: str(row.nonce),
    createdAt: num(row.created_at),
    deliveredAt: numOrNull(row.delivered_at),
  }
}

/**
 * Postgres adapter for the store port. All timestamps are epoch milliseconds
 * stored as `bigint`; `pg` returns bigints as strings, so they are converted at
 * the boundary.
 */
export class PostgresStore implements ApiStore {
  private readonly db: Pool | PoolClient
  private readonly inTransaction: boolean

  private constructor(db: Pool | PoolClient, inTransaction: boolean) {
    this.db = db
    this.inTransaction = inTransaction
  }

  static fromPool(pool: Pool): PostgresStore {
    return new PostgresStore(pool, false)
  }

  async transaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    if (this.inTransaction) return fn(this)

    const pool = this.db as Pool
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(new PostgresStore(client, true))
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  private async query(text: string, values: unknown[] = []): Promise<QueryResultLike> {
    const result = await this.db.query(text, values)
    return { rows: result.rows as Array<Record<string, unknown>>, rowCount: result.rowCount }
  }

  async createAccount(record: AccountRecord): Promise<void> {
    try {
      await this.query(
        `INSERT INTO accounts (id, email, name, password_hash, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [record.id, record.email, record.name, record.passwordHash, record.createdAt, record.updatedAt],
      )
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateEmailError(record.email)
      throw error
    }
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const { rows } = await this.query('SELECT * FROM accounts WHERE email = $1', [email])
    const row = rows[0]
    return row === undefined ? null : mapAccount(row)
  }

  async findAccountById(id: string): Promise<AccountRecord | null> {
    const { rows } = await this.query('SELECT * FROM accounts WHERE id = $1', [id])
    const row = rows[0]
    return row === undefined ? null : mapAccount(row)
  }

  async updateAccountProfile(id: string, patch: AccountProfilePatch, updatedAt: number): Promise<AccountRecord> {
    let result: QueryResultLike
    try {
      result = await this.query(
        `UPDATE accounts
            SET name = COALESCE($2::text, name),
                email = COALESCE($3::text, email),
                updated_at = $4
          WHERE id = $1
          RETURNING *`,
        [id, patch.name ?? null, patch.email ?? null, updatedAt],
      )
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateEmailError(patch.email ?? '')
      throw error
    }

    const row = result.rows[0]
    if (row === undefined) throw new AccountNotFoundError(id)
    return mapAccount(row)
  }

  async createSession(record: SessionRecord): Promise<void> {
    await this.query(
      `INSERT INTO sessions (id, account_id, refresh_token_hash, created_at, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [record.id, record.accountId, record.refreshTokenHash, record.createdAt, record.expiresAt, record.revokedAt],
    )
  }

  async findSessionById(id: string): Promise<SessionRecord | null> {
    const { rows } = await this.query('SELECT * FROM sessions WHERE id = $1', [id])
    const row = rows[0]
    return row === undefined ? null : mapSession(row)
  }

  async revokeSession(id: string, revokedAt: number): Promise<void> {
    await this.query('UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL', [id, revokedAt])
  }

  async createDevice(record: DeviceRecord): Promise<void> {
    await this.query(
      `INSERT INTO devices (id, account_id, name, platform, created_at, last_seen_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [record.id, record.accountId, record.name, record.platform, record.createdAt, record.lastSeenAt, record.revokedAt],
    )
  }

  async listDevices(accountId: string): Promise<DeviceRecord[]> {
    const { rows } = await this.query(
      'SELECT * FROM devices WHERE account_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC',
      [accountId],
    )
    return rows.map(mapDevice)
  }

  async findDevice(accountId: string, deviceId: string): Promise<DeviceRecord | null> {
    const { rows } = await this.query('SELECT * FROM devices WHERE account_id = $1 AND id = $2', [accountId, deviceId])
    const row = rows[0]
    return row === undefined ? null : mapDevice(row)
  }

  async findActiveDeviceByName(accountId: string, name: string): Promise<DeviceRecord | null> {
    const { rows } = await this.query(
      `SELECT * FROM devices
       WHERE account_id = $1 AND revoked_at IS NULL AND lower(name) = lower($2)
       LIMIT 1`,
      [accountId, name],
    )
    const row = rows[0]
    return row === undefined ? null : mapDevice(row)
  }

  async revokeDevice(accountId: string, deviceId: string, revokedAt: number): Promise<boolean> {
    const { rowCount } = await this.query(
      'UPDATE devices SET revoked_at = $3 WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL',
      [accountId, deviceId, revokedAt],
    )
    return (rowCount ?? 0) > 0
  }

  async countActiveDevices(accountId: string): Promise<number> {
    const { rows } = await this.query(
      'SELECT COUNT(*)::int AS count FROM devices WHERE account_id = $1 AND revoked_at IS NULL',
      [accountId],
    )
    return num(rows[0]?.count ?? 0)
  }

  async getEntitlement(accountId: string): Promise<EntitlementRecord | null> {
    const { rows } = await this.query('SELECT * FROM entitlements WHERE account_id = $1', [accountId])
    const row = rows[0]
    return row === undefined ? null : mapEntitlement(row)
  }

  async saveEntitlement(record: EntitlementRecord): Promise<void> {
    await this.query(
      `INSERT INTO entitlements (account_id, plan, status, bots_used, trial_ends_at, period_ends_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (account_id) DO UPDATE SET
         plan = EXCLUDED.plan,
         status = EXCLUDED.status,
         bots_used = EXCLUDED.bots_used,
         trial_ends_at = EXCLUDED.trial_ends_at,
         period_ends_at = EXCLUDED.period_ends_at,
         updated_at = EXCLUDED.updated_at`,
      [
        record.accountId,
        record.plan,
        record.status,
        record.botsUsed,
        record.trialEndsAt,
        record.periodEndsAt,
        record.updatedAt,
      ],
    )
  }

  async upsertSubscription(record: SubscriptionRecord): Promise<void> {
    await this.query(
      `INSERT INTO subscriptions
         (id, account_id, plan, status, provider, provider_subscription_id, current_period_end, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         plan = EXCLUDED.plan,
         status = EXCLUDED.status,
         current_period_end = EXCLUDED.current_period_end,
         updated_at = EXCLUDED.updated_at`,
      [
        record.id,
        record.accountId,
        record.plan,
        record.status,
        record.provider,
        record.providerSubscriptionId,
        record.currentPeriodEnd,
        record.createdAt,
        record.updatedAt,
      ],
    )
  }

  async findSubscription(accountId: string): Promise<SubscriptionRecord | null> {
    const { rows } = await this.query(
      'SELECT * FROM subscriptions WHERE account_id = $1 ORDER BY updated_at DESC LIMIT 1',
      [accountId],
    )
    const row = rows[0]
    return row === undefined ? null : mapSubscription(row)
  }

  async findSubscriptionByProviderId(provider: string, providerSubscriptionId: string): Promise<SubscriptionRecord | null> {
    const { rows } = await this.query(
      'SELECT * FROM subscriptions WHERE provider = $1 AND provider_subscription_id = $2 LIMIT 1',
      [provider, providerSubscriptionId],
    )
    const row = rows[0]
    return row === undefined ? null : mapSubscription(row)
  }

  async claimWebhookEvent(input: WebhookEventInput): Promise<boolean> {
    const { rowCount } = await this.query(
      `INSERT INTO webhook_events (provider, event_id, type, received_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (provider, event_id) DO NOTHING`,
      [input.provider, input.eventId, input.type, input.at],
    )
    return (rowCount ?? 0) === 1
  }

  async invalidatePairingCodes(accountId: string, at: number): Promise<void> {
    await this.query('UPDATE pairing_codes SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL', [accountId, at])
  }

  async createPairingCode(record: PairingCodeRecord): Promise<void> {
    await this.query(
      `INSERT INTO pairing_codes (id, account_id, code_hash, created_at, expires_at, used_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [record.id, record.accountId, record.codeHash, record.createdAt, record.expiresAt, record.usedAt],
    )
  }

  async consumePairingCode(accountId: string, codeHash: string, now: number): Promise<boolean> {
    // One statement, so two parallel redemptions cannot both match: the row lock
    // serialises them and the loser sees `used_at` set.
    const { rowCount } = await this.query(
      `UPDATE pairing_codes
          SET used_at = $3
        WHERE account_id = $1
          AND code_hash = $2
          AND used_at IS NULL
          AND expires_at > $3`,
      [accountId, codeHash, now],
    )
    return (rowCount ?? 0) === 1
  }

  async consumePairingCodeAnyAccount(codeHash: string, now: number): Promise<PairingCodeRecord | null> {
    const { rows } = await this.query(
      `UPDATE pairing_codes
          SET used_at = $2
        WHERE code_hash = $1
          AND used_at IS NULL
          AND expires_at > $2
        RETURNING *`,
      [codeHash, now],
    )
    const row = rows[0]
    return row === undefined ? null : mapPairingCode(row)
  }

  async createApprovalLink(record: ApprovalLinkRecord): Promise<void> {
    try {
      await this.query(
        `INSERT INTO approval_links
           (id, account_id, install_id, request_id, device_id, token_hash, capability, args_hash,
            title, body, tool, key_args, risk_summary, recipient, status, created_at, expires_at,
            decided_at, decided_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          record.id,
          record.accountId,
          record.installId,
          record.requestId,
          record.deviceId,
          record.tokenHash,
          record.capability,
          record.argsHash,
          record.title,
          record.body,
          record.tool,
          record.keyArgs,
          record.riskSummary,
          record.recipient,
          record.status,
          record.createdAt,
          record.expiresAt,
          record.decidedAt,
          record.decidedBy,
        ],
      )
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateApprovalLinkError(record.installId, record.requestId)
      throw error
    }
  }

  async findApprovalLinkById(id: string): Promise<ApprovalLinkRecord | null> {
    const { rows } = await this.query('SELECT * FROM approval_links WHERE id = $1', [id])
    const row = rows[0]
    return row === undefined ? null : mapApprovalLink(row)
  }

  async findApprovalLinkByInstallRequest(
    installId: string,
    requestId: string,
  ): Promise<ApprovalLinkRecord | null> {
    const { rows } = await this.query(
      'SELECT * FROM approval_links WHERE install_id = $1 AND request_id = $2',
      [installId, requestId],
    )
    const row = rows[0]
    return row === undefined ? null : mapApprovalLink(row)
  }

  async refreshApprovalLink(input: ApprovalLinkRefresh): Promise<ApprovalLinkRecord | null> {
    const { rows } = await this.query(
      `UPDATE approval_links
          SET token_hash = $2,
              args_hash = $3,
              title = $4,
              body = $5,
              tool = $6,
              key_args = $7,
              risk_summary = $8,
              recipient = $9,
              expires_at = $10,
              status = 'pending',
              decided_at = NULL,
              decided_by = NULL
        WHERE id = $1
          AND status IN ('pending', 'expired')
        RETURNING *`,
      [
        input.id,
        input.tokenHash,
        input.argsHash,
        input.title,
        input.body,
        input.tool,
        input.keyArgs,
        input.riskSummary,
        input.recipient,
        input.expiresAt,
      ],
    )
    const row = rows[0]
    return row === undefined ? null : mapApprovalLink(row)
  }

  async recordApprovalDecision(record: ApprovalDecisionRecord): Promise<boolean> {
    const { rowCount } = await this.query(
      `INSERT INTO approval_decisions
         (id, link_id, account_id, install_id, request_id, envelope, nonce, created_at, delivered_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (link_id) DO NOTHING`,
      [
        record.id,
        record.linkId,
        record.accountId,
        record.installId,
        record.requestId,
        record.envelope,
        record.nonce,
        record.createdAt,
        record.deliveredAt,
      ],
    )
    return (rowCount ?? 0) === 1
  }

  async markApprovalLinkDecided(
    id: string,
    status: 'approved' | 'rejected' | 'expired',
    decidedAt: number,
    decidedBy: string,
  ): Promise<boolean> {
    const { rowCount } = await this.query(
      `UPDATE approval_links
          SET status = $2, decided_at = $3, decided_by = $4
        WHERE id = $1 AND status = 'pending'`,
      [id, status, decidedAt, decidedBy],
    )
    return (rowCount ?? 0) === 1
  }

  async claimApprovalDecisions(
    installId: string,
    accountId: string,
    at: number,
  ): Promise<ApprovalDecisionRecord[]> {
    const { rows } = await this.query(
      `UPDATE approval_decisions
          SET delivered_at = $3
        WHERE id IN (
          SELECT id FROM approval_decisions
           WHERE install_id = $1 AND account_id = $2 AND delivered_at IS NULL
           ORDER BY created_at
        )
        RETURNING *`,
      [installId, accountId, at],
    )
    return rows.map(mapApprovalDecision)
  }

  async getApprovalEmailSettings(accountId: string): Promise<ApprovalEmailSettingsRecord | null> {
    const { rows } = await this.query('SELECT * FROM approval_email_settings WHERE account_id = $1', [accountId])
    const row = rows[0]
    if (row === undefined) return null
    return {
      accountId: str(row.account_id),
      address: str(row.address),
      channel: 'email',
      updatedAt: num(row.updated_at),
    }
  }

  async saveApprovalEmailSettings(record: ApprovalEmailSettingsRecord): Promise<void> {
    await this.query(
      `INSERT INTO approval_email_settings (account_id, address, channel, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id) DO UPDATE SET
         address = EXCLUDED.address,
         channel = EXCLUDED.channel,
         updated_at = EXCLUDED.updated_at`,
      [record.accountId, record.address, record.channel, record.updatedAt],
    )
  }

  async appendApprovalAudit(record: ApprovalAuditRecord): Promise<void> {
    await this.query(
      `INSERT INTO approval_audit_events (id, link_id, account_id, event, at, detail)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING`,
      [record.id, record.linkId, record.accountId, record.event, record.at, record.detail],
    )
  }
}
