/**
 * Canonical table names. Sessions must not invent different names: the runtime
 * (S4) owns the SQLite schema and the control-plane (S2) owns Postgres. Both
 * migrate forward-only.
 */

/** Desktop-local durable state (SQLite). */
export const SQLITE_TABLES = [
  'bots',
  'tasks',
  'steps',
  'checkpoints',
  'events',
  'approvals',
  'settings',
  'automation_workflows',
  'automation_triggers',
  'automation_agents',
  'automation_memory',
  'automation_trigger_ledger',
  // Harness adaptation (HX1–HX16).
  'approval_requests',
  'approval_decisions',
  'approval_tokens',
  'run_state',
  'budget_state',
  'progress_artifacts',
  'audit_events',
  'trigger_dedupe',
  'delegations',
  'notifications',
  'policy_decisions',
  'credential_leases',
  'sandbox_snapshots',
  'migrations',
] as const
export type SqliteTable = (typeof SQLITE_TABLES)[number]

/** Control-plane state (Postgres). */
export const POSTGRES_TABLES = [
  'accounts',
  'devices',
  'sessions',
  'pairing_codes',
  'entitlements',
  'subscriptions',
  'webhook_events',
  'migrations',
] as const
export type PostgresTable = (typeof POSTGRES_TABLES)[number]

/** Column-name hints shared by both sides, to keep joins/reporting consistent. */
export const COMMON_COLUMNS = Object.freeze({
  id: 'id',
  accountId: 'account_id',
  botId: 'bot_id',
  taskId: 'task_id',
  seq: 'seq',
  type: 'type',
  ts: 'ts',
  payload: 'payload',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
})
