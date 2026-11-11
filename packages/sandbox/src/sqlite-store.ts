import type {
  BotId,
  CredentialLease,
  CredentialScope,
  SandboxEgressPolicy,
  SandboxState,
  TaskId,
} from '@h1bot/contracts'
import { HARNESS_PROXY_EGRESS } from './file-sandbox.js'

/** Values both the runtime's `RuntimeDatabase` and Bun's driver accept. */
export type DbValue = string | number | null | Uint8Array

/**
 * Structural view of the runtime's SQLite adapter. `@h1bot/runtime` exposes
 * exactly these three methods, so a real database can be passed directly
 * without this package depending on the runtime.
 */
export interface DbExecutor {
  run(sql: string, params?: readonly DbValue[]): number
  get<T>(sql: string, params?: readonly DbValue[]): T | undefined | null
  all<T>(sql: string, params?: readonly DbValue[]): T[]
}

/** Durable sandbox metadata. `rootDir` never leaves the row's label JSON. */
export interface SandboxRecord {
  readonly id: string
  readonly botId: BotId
  readonly rootDir: string
  readonly workspaceDir: string
  readonly state: SandboxState
  readonly createdAt: number
  readonly egress: SandboxEgressPolicy
}

/** Snapshot row (mirrors `sandbox_snapshots`). */
export interface SnapshotRecord {
  readonly id: string
  readonly sandboxId: string
  readonly botId: BotId
  readonly label?: string
  readonly dir: string
  readonly files: number
  readonly bytes: number
  readonly createdAt: number
}

/**
 * Sandbox persistence boundary. `sandbox_snapshots` is the only sandbox table
 * in the frozen schema; sandbox rows use a NULL label and carry their metadata
 * in `label`'s JSON, while snapshot rows always have a non-NULL label.
 */
export interface SandboxStore {
  saveSandbox(record: SandboxRecord): Promise<void>
  getSandbox(id: string): Promise<SandboxRecord | null>
  listSandboxes(botId?: BotId): Promise<readonly SandboxRecord[]>
  saveSnapshot(snapshot: SnapshotRecord): Promise<void>
  listSnapshots(sandboxId?: string): Promise<readonly SnapshotRecord[]>
}

/** Durable lease metadata — never a secret value. */
export interface LeaseRecord {
  readonly leaseId: string
  readonly secretKey: string
  readonly scope: CredentialScope
  readonly issuedAt: number
  readonly expiresAt: number
  readonly revokedAt?: number
}

/** Credential-lease persistence boundary (`credential_leases`). */
export interface LeaseStore {
  save(record: LeaseRecord): Promise<void>
  get(leaseId: string): Promise<LeaseRecord | null>
  list(filter?: { readonly botId?: BotId; readonly taskId?: TaskId }): Promise<readonly LeaseRecord[]>
}

const RECORD_VERSION = 1
/**
 * `sandbox_snapshots` is the only sandbox table in the frozen schema, so both
 * kinds of row live there: sandbox metadata rows and snapshot rows, told apart
 * by a reserved label prefix.
 */
const RECORD_LABEL_PREFIX = '@h1bot/sandbox/record:'
const SNAPSHOT_LABEL_PREFIX = '@h1bot/sandbox/snapshot:'

interface SandboxRow {
  readonly id: string
  readonly sandbox_id: string
  readonly bot_id: string
  readonly label: string | null
  readonly dir: string
  readonly files: number
  readonly bytes: number
  readonly created_at: number
}

interface LeaseRow {
  readonly lease_id: string
  readonly task_id: string
  readonly bot_id: string
  readonly tool: string
  readonly secret_key: string
  readonly scope: string
  readonly issued_at: number
  readonly expires_at: number
  readonly revoked_at: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readState(value: unknown): SandboxState {
  return value === 'created' || value === 'ready' || value === 'snapshotted' || value === 'destroyed'
    ? value
    : 'ready'
}

function readEgress(value: unknown): SandboxEgressPolicy {
  if (!isRecord(value) || value.mode !== 'harness-proxy' || !Array.isArray(value.allowedHosts)) {
    return HARNESS_PROXY_EGRESS
  }
  const hosts: string[] = []
  for (const host of value.allowedHosts) {
    if (typeof host === 'string' && host !== '' && !hosts.includes(host)) hosts.push(host)
  }
  return Object.freeze({ mode: 'harness-proxy', allowedHosts: Object.freeze(hosts) })
}

function rowToSandbox(row: SandboxRow): SandboxRecord {
  let state: SandboxState = 'ready'
  let egress: SandboxEgressPolicy = HARNESS_PROXY_EGRESS
  let rootDir = ''
  if (row.label !== null && row.label.startsWith(RECORD_LABEL_PREFIX)) {
    try {
      const parsed = JSON.parse(row.label.slice(RECORD_LABEL_PREFIX.length)) as unknown
      if (isRecord(parsed)) {
        state = readState(parsed.state)
        egress = readEgress(parsed.egress)
        if (typeof parsed.rootDir === 'string') rootDir = parsed.rootDir
      }
    } catch {
      // A corrupt metadata blob must not grant a wider root; keep it empty so
      // the sandbox is unusable rather than unbounded.
    }
  }
  return Object.freeze({
    id: row.id,
    botId: row.bot_id,
    rootDir,
    workspaceDir: row.dir,
    state,
    createdAt: row.created_at,
    egress,
  })
}

function readScope(raw: string, fallback: { botId: string; taskId: string; tool: string }): CredentialScope {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = null
  }
  if (!isRecord(parsed)) {
    return Object.freeze({ ...fallback, purpose: '' })
  }
  const botId = typeof parsed.botId === 'string' ? parsed.botId : fallback.botId
  const taskId = typeof parsed.taskId === 'string' ? parsed.taskId : fallback.taskId
  const tool = typeof parsed.tool === 'string' ? parsed.tool : fallback.tool
  const purpose = typeof parsed.purpose === 'string' ? parsed.purpose : ''
  const hosts: string[] = []
  if (Array.isArray(parsed.hosts)) {
    for (const host of parsed.hosts) {
      if (typeof host === 'string') hosts.push(host)
    }
  }
  return Object.freeze({
    botId,
    taskId,
    tool,
    purpose,
    ...(hosts.length === 0 ? {} : { hosts: Object.freeze(hosts) }),
  })
}

function rowToLease(row: LeaseRow): LeaseRecord {
  const lease: CredentialLease = Object.freeze({
    leaseId: row.lease_id,
    secretKey: row.secret_key,
    scope: readScope(row.scope, { botId: row.bot_id, taskId: row.task_id, tool: row.tool }),
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
  })
  return lease
}

function rowToSnapshot(row: SandboxRow): SnapshotRecord {
  const raw = row.label === null ? '' : row.label
  const label = raw.startsWith(SNAPSHOT_LABEL_PREFIX)
    ? raw.slice(SNAPSHOT_LABEL_PREFIX.length)
    : raw
  return Object.freeze({
    id: row.id,
    sandboxId: row.sandbox_id ?? row.id,
    botId: row.bot_id,
    ...(label === '' ? {} : { label }),
    dir: row.dir,
    files: row.files,
    bytes: row.bytes,
    createdAt: row.created_at,
  })
}

const SELECT_SANDBOX = 'SELECT id, sandbox_id, bot_id, label, dir, files, bytes, created_at FROM sandbox_snapshots'
const SELECT_LEASE =
  'SELECT lease_id, task_id, bot_id, tool, secret_key, scope, issued_at, expires_at, revoked_at FROM credential_leases'

/** `sandbox_snapshots`-backed store (the freed DB schema already owns it). */
export class SqliteSandboxStore implements SandboxStore {
  private readonly db: DbExecutor

  constructor(db: DbExecutor) {
    this.db = db
  }

  async saveSandbox(record: SandboxRecord): Promise<void> {
    const meta = JSON.stringify({
      v: RECORD_VERSION,
      state: record.state,
      egress: { mode: record.egress.mode, allowedHosts: [...record.egress.allowedHosts] },
      rootDir: record.rootDir,
    })
    this.db.run(
      `INSERT INTO sandbox_snapshots (id, sandbox_id, bot_id, label, dir, files, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)
       ON CONFLICT (id) DO UPDATE SET
         sandbox_id = excluded.sandbox_id,
         bot_id = excluded.bot_id,
         label = excluded.label,
         dir = excluded.dir,
         created_at = excluded.created_at`,
      [record.id, record.id, record.botId, `${RECORD_LABEL_PREFIX}${meta}`, record.workspaceDir, record.createdAt],
    )
  }

  async getSandbox(id: string): Promise<SandboxRecord | null> {
    const row = this.db.get<SandboxRow>(`${SELECT_SANDBOX} WHERE id = ?`, [id])
    if (row === undefined || row === null || row.label === null) return null
    if (!row.label.startsWith(RECORD_LABEL_PREFIX)) return null
    return rowToSandbox(row)
  }

  async listSandboxes(botId?: BotId): Promise<readonly SandboxRecord[]> {
    const rows =
      botId === undefined
        ? this.db.all<SandboxRow>(
            `${SELECT_SANDBOX} WHERE label LIKE ? ORDER BY created_at ASC, id ASC`,
            [`${RECORD_LABEL_PREFIX}%`],
          )
        : this.db.all<SandboxRow>(
            `${SELECT_SANDBOX} WHERE label LIKE ? AND bot_id = ? ORDER BY created_at ASC, id ASC`,
            [`${RECORD_LABEL_PREFIX}%`, botId],
          )
    return rows.map(rowToSandbox)
  }

  async saveSnapshot(snapshot: SnapshotRecord): Promise<void> {
    this.db.run(
      `INSERT INTO sandbox_snapshots (id, sandbox_id, bot_id, label, dir, files, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         sandbox_id = excluded.sandbox_id,
         bot_id = excluded.bot_id,
         label = excluded.label,
         dir = excluded.dir,
         files = excluded.files,
         bytes = excluded.bytes,
         created_at = excluded.created_at`,
      [
        snapshot.id,
        snapshot.sandboxId,
        snapshot.botId,
        snapshot.label === undefined ? SNAPSHOT_LABEL_PREFIX : `${SNAPSHOT_LABEL_PREFIX}${snapshot.label}`,
        snapshot.dir,
        snapshot.files,
        snapshot.bytes,
        snapshot.createdAt,
      ],
    )
  }

  async listSnapshots(sandboxId?: string): Promise<readonly SnapshotRecord[]> {
    const rows =
      sandboxId === undefined
        ? this.db.all<SandboxRow>(
            `${SELECT_SANDBOX} WHERE label LIKE ? ORDER BY created_at ASC, id ASC`,
            [`${SNAPSHOT_LABEL_PREFIX}%`],
          )
        : this.db.all<SandboxRow>(
            `${SELECT_SANDBOX} WHERE label LIKE ? AND sandbox_id = ? ORDER BY created_at ASC, id ASC`,
            [`${SNAPSHOT_LABEL_PREFIX}%`, sandboxId],
          )
    return rows.map(rowToSnapshot)
  }
}

/** `credential_leases`-backed store. Holds metadata only, never a value. */
export class SqliteLeaseStore implements LeaseStore {
  private readonly db: DbExecutor

  constructor(db: DbExecutor) {
    this.db = db
  }

  async save(record: LeaseRecord): Promise<void> {
    this.db.run(
      `INSERT INTO credential_leases
         (lease_id, task_id, bot_id, tool, secret_key, scope, issued_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (lease_id) DO UPDATE SET
         revoked_at = COALESCE(credential_leases.revoked_at, excluded.revoked_at)`,
      [
        record.leaseId,
        record.scope.taskId,
        record.scope.botId,
        record.scope.tool,
        record.secretKey,
        JSON.stringify(record.scope),
        record.issuedAt,
        record.expiresAt,
        record.revokedAt ?? null,
      ],
    )
  }

  async get(leaseId: string): Promise<LeaseRecord | null> {
    const row = this.db.get<LeaseRow>(`${SELECT_LEASE} WHERE lease_id = ?`, [leaseId])
    return row === undefined || row === null ? null : rowToLease(row)
  }

  async list(
    filter: { readonly botId?: BotId; readonly taskId?: TaskId } = {},
  ): Promise<readonly LeaseRecord[]> {
    const clauses: string[] = []
    const params: DbValue[] = []
    if (filter.taskId !== undefined) {
      clauses.push('task_id = ?')
      params.push(filter.taskId)
    }
    if (filter.botId !== undefined) {
      clauses.push('bot_id = ?')
      params.push(filter.botId)
    }
    const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
    return this.db
      .all<LeaseRow>(`${SELECT_LEASE}${where} ORDER BY issued_at ASC, lease_id ASC`, params)
      .map(rowToLease)
  }
}

/** In-memory store with the same interface, for tests and single-process runs. */
export class InMemorySandboxStore implements SandboxStore {
  private readonly sandboxes = new Map<string, SandboxRecord>()
  private readonly snapshots = new Map<string, SnapshotRecord>()

  async saveSandbox(record: SandboxRecord): Promise<void> {
    this.sandboxes.set(record.id, record)
  }

  async getSandbox(id: string): Promise<SandboxRecord | null> {
    return this.sandboxes.get(id) ?? null
  }

  async listSandboxes(botId?: BotId): Promise<readonly SandboxRecord[]> {
    return [...this.sandboxes.values()]
      .filter((record) => botId === undefined || record.botId === botId)
      .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  async saveSnapshot(snapshot: SnapshotRecord): Promise<void> {
    this.snapshots.set(snapshot.id, snapshot)
  }

  async listSnapshots(sandboxId?: string): Promise<readonly SnapshotRecord[]> {
    return [...this.snapshots.values()]
      .filter((snapshot) => sandboxId === undefined || snapshot.sandboxId === sandboxId)
      .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }
}

export class InMemoryLeaseStore implements LeaseStore {
  private readonly leases = new Map<string, LeaseRecord>()

  async save(record: LeaseRecord): Promise<void> {
    const existing = this.leases.get(record.leaseId)
    if (existing?.revokedAt !== undefined) {
      this.leases.set(record.leaseId, Object.freeze({ ...record, revokedAt: existing.revokedAt }))
      return
    }
    this.leases.set(record.leaseId, record)
  }

  async get(leaseId: string): Promise<LeaseRecord | null> {
    return this.leases.get(leaseId) ?? null
  }

  async list(
    filter: { readonly botId?: BotId; readonly taskId?: TaskId } = {},
  ): Promise<readonly LeaseRecord[]> {
    return [...this.leases.values()]
      .filter((lease) => filter.botId === undefined || lease.scope.botId === filter.botId)
      .filter((lease) => filter.taskId === undefined || lease.scope.taskId === filter.taskId)
      .toSorted((a, b) => a.issuedAt - b.issuedAt || a.leaseId.localeCompare(b.leaseId))
  }
}
