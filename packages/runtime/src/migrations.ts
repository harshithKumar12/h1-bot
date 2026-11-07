/**
 * Forward-only SQLite migrations (R14). Never edit a shipped migration: append
 * a new one. The runner hashes every entry and refuses to open a database whose
 * recorded history does not match the prefix of this list.
 */
export interface Migration {
  /** Stable, ordered name. Used as the unique key in the `migrations` table. */
  readonly name: string
  /** One or more SQL statements, executed in a single transaction. */
  readonly sql: string
}

export const MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    name: '0001_initial',
    sql: `
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        instructions TEXT,
        permission_level TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        state TEXT NOT NULL,
        parent_id TEXT,
        workspace_dir TEXT NOT NULL,
        permission_level TEXT NOT NULL,
        model TEXT NOT NULL,
        instructions TEXT,
        todos TEXT NOT NULL DEFAULT '[]',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        max_step_attempts INTEGER NOT NULL DEFAULT 3,
        step_timeout_ms INTEGER,
        task_timeout_ms INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_error TEXT,
        last_checkpoint_id TEXT,
        idempotency_key TEXT,
        lease_owner TEXT,
        lease_expires_at INTEGER,
        lease_heartbeat_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS tasks_idempotency_idx
        ON tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS steps (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        todo_id TEXT,
        label TEXT NOT NULL,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        error TEXT,
        idempotency_key TEXT,
        UNIQUE(task_id, seq)
      );
      CREATE INDEX IF NOT EXISTS steps_task_idx ON steps(task_id, seq);

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        step_id TEXT,
        label TEXT,
        state TEXT NOT NULL,
        workspace_snapshot TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS checkpoints_task_idx ON checkpoints(task_id, created_at);

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        ts INTEGER NOT NULL,
        payload TEXT NOT NULL,
        UNIQUE(task_id, seq)
      );
      CREATE INDEX IF NOT EXISTS events_task_idx ON events(task_id, seq);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        tool_call TEXT NOT NULL,
        reason TEXT NOT NULL,
        outcome TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        UNIQUE(task_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS approvals_task_idx ON approvals(task_id, created_at);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    name: '0002_task_progress_index',
    sql: `
      CREATE INDEX IF NOT EXISTS tasks_bot_state_idx ON tasks(bot_id, state);
      CREATE INDEX IF NOT EXISTS tasks_state_updated_idx ON tasks(state, updated_at);
    `,
  },
  {
    // Reserves the automation table names that `SQLITE_TABLES` now requires.
    // Column shape is deliberately generic: the automation stores (S8) choose what
    // goes in `data`, and S4 refines the columns with later forward-only migrations.
    name: '0003_automation_tables',
    sql: `
      CREATE TABLE IF NOT EXISTS automation_workflows (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS automation_workflows_account_idx
        ON automation_workflows(account_id);

      CREATE TABLE IF NOT EXISTS automation_triggers (
        id TEXT PRIMARY KEY,
        workflow_id TEXT,
        data TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS automation_triggers_workflow_idx
        ON automation_triggers(workflow_id);

      CREATE TABLE IF NOT EXISTS automation_agents (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS automation_agents_account_idx
        ON automation_agents(account_id);

      CREATE TABLE IF NOT EXISTS automation_memory (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        scope_id TEXT,
        key TEXT NOT NULL,
        data TEXT NOT NULL,
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS automation_memory_lookup_idx
        ON automation_memory(account_id, scope, key);

      CREATE TABLE IF NOT EXISTS automation_trigger_ledger (
        key TEXT PRIMARY KEY,
        claimed_at INTEGER NOT NULL
      );
    `,
  },
  {
    // S8/S7b persistence: user-created reusable templates live next to the
    // workflow and trigger tables so the automation manager can re-hydrate on
    // boot. `data` holds the normalised `TaskTemplate` JSON.
    name: '0004_automation_templates',
    sql: `
      CREATE TABLE IF NOT EXISTS automation_templates (
        id TEXT PRIMARY KEY,
        category TEXT,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS automation_templates_category_idx
        ON automation_templates(category);
    `,
  },
])
