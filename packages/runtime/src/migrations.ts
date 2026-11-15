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
  {
    // Harness adaptation 0005 (WP-B): durable approvals, scoped tokens, run
    // state, policy/standing approval audit. `approval_requests` is additive;
    // the pre-HX `approvals` table stays readable for old history.
    name: '0005_durable_approvals',
    sql: `
      CREATE TABLE IF NOT EXISTS approval_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        run_id TEXT,
        step_id TEXT,
        todo_id TEXT,
        tool TEXT NOT NULL,
        args TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        risk_summary TEXT NOT NULL,
        proposed_outcome TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        mandatory INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        decided_at INTEGER,
        decided_by TEXT,
        escalation_level INTEGER NOT NULL DEFAULT 0,
        escalated_at INTEGER,
        idempotency_key TEXT NOT NULL,
        bundle_id TEXT,
        UNIQUE(task_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS approval_requests_status_idx
        ON approval_requests(status, created_at);
      CREATE INDEX IF NOT EXISTS approval_requests_bundle_idx ON approval_requests(bundle_id);
      CREATE INDEX IF NOT EXISTS approval_requests_task_idx ON approval_requests(task_id, created_at);

      CREATE TABLE IF NOT EXISTS approval_decisions (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        decided_by TEXT NOT NULL,
        decided_at INTEGER NOT NULL,
        reason TEXT,
        token_id TEXT
      );
      CREATE INDEX IF NOT EXISTS approval_decisions_request_idx
        ON approval_decisions(request_id, decided_at);

      CREATE TABLE IF NOT EXISTS approval_tokens (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        approver TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        signature TEXT NOT NULL,
        consumed_at INTEGER,
        UNIQUE(request_id)
      );
      CREATE INDEX IF NOT EXISTS approval_tokens_scope_idx
        ON approval_tokens(task_id, step_id, tool, consumed_at);

      CREATE TABLE IF NOT EXISTS run_state (
        task_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 0,
        pause_reason TEXT,
        paused_at INTEGER,
        resumed_at INTEGER,
        pending_approval_id TEXT,
        data TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS policy_decisions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        tier TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        auto_approved INTEGER NOT NULL DEFAULT 0,
        approval_id TEXT,
        outcome TEXT,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS policy_decisions_task_idx ON policy_decisions(task_id, at);

      CREATE TABLE IF NOT EXISTS standing_approvals (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        tier TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        max_uses INTEGER NOT NULL,
        uses INTEGER NOT NULL DEFAULT 0,
        created_from TEXT,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS standing_approvals_lookup_idx
        ON standing_approvals(bot_id, tool, args_hash);
    `,
  },
  {
    // Harness adaptation 0006 (WP-D): durable budgets and take-over control.
    name: '0006_budgets',
    sql: `
      CREATE TABLE IF NOT EXISTS budget_state (
        run_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        limits TEXT NOT NULL DEFAULT '{}',
        usage TEXT NOT NULL DEFAULT '{}',
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        stopped INTEGER NOT NULL DEFAULT 0,
        stop_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS budget_state_task_idx ON budget_state(task_id);
    `,
  },
  {
    // Harness adaptation 0007 (WP-E): structured audit + durable progress.
    name: '0007_audit_and_progress',
    sql: `
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        run_id TEXT,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        ts INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS audit_events_seq_idx ON audit_events(task_id, seq);
      CREATE INDEX IF NOT EXISTS audit_events_run_idx ON audit_events(run_id, seq);

      CREATE TABLE IF NOT EXISTS progress_artifacts (
        run_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    // Harness adaptation 0008 (WP-G): trigger dedupe and delegations.
    name: '0008_triggers_and_delegation',
    sql: `
      CREATE TABLE IF NOT EXISTS trigger_dedupe (
        key TEXT PRIMARY KEY,
        outcome TEXT NOT NULL,
        task_id TEXT,
        run_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trigger_dedupe_task_idx ON trigger_dedupe(task_id);

      CREATE TABLE IF NOT EXISTS delegations (
        id TEXT PRIMARY KEY,
        parent_task_id TEXT NOT NULL,
        child_task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        allowed_tools TEXT NOT NULL,
        max_risk_tier TEXT NOT NULL,
        approval_owner TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS delegations_parent_idx ON delegations(parent_task_id);
    `,
  },
  {
    // Harness adaptation 0009 (WP-C + WP-F): notification inbox, credential
    // leases and sandbox snapshots.
    name: '0009_notifications',
    sql: `
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        request_id TEXT,
        kind TEXT NOT NULL,
        channel TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sent_at INTEGER,
        dedupe_key TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_idx
        ON notifications(dedupe_key) WHERE dedupe_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS notifications_request_idx ON notifications(request_id, created_at);

      CREATE TABLE IF NOT EXISTS credential_leases (
        lease_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        secret_key TEXT NOT NULL,
        scope TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS credential_leases_task_idx ON credential_leases(task_id);

      CREATE TABLE IF NOT EXISTS sandbox_snapshots (
        id TEXT PRIMARY KEY,
        sandbox_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        label TEXT,
        dir TEXT NOT NULL,
        files INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sandbox_snapshots_sandbox_idx ON sandbox_snapshots(sandbox_id);
    `,
  },
  {
    // M1 (FB8): per-bot scoped memory. The table is additive and inert until the
    // `memory` flag is on and a bot opts in, so an install that never uses it
    // keeps its previous behaviour. `memory_entries_fts` is an external-content
    // FTS5 index kept in sync by the three triggers below.
    name: '0011_memory',
    sql: `
      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        key TEXT NOT NULL,
        kind TEXT NOT NULL,
        value TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        status TEXT,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER,
        UNIQUE(scope, scope_id, key)
      );
      CREATE INDEX IF NOT EXISTS memory_entries_scope_idx
        ON memory_entries(scope, scope_id, updated_at);
      CREATE INDEX IF NOT EXISTS memory_entries_kind_idx
        ON memory_entries(scope, scope_id, kind);
      CREATE INDEX IF NOT EXISTS memory_entries_expiry_idx ON memory_entries(expires_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(
        key,
        value,
        tags,
        content='memory_entries',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS memory_entries_ai AFTER INSERT ON memory_entries BEGIN
        INSERT INTO memory_entries_fts(rowid, key, value, tags)
        VALUES (new.rowid, new.key, new.value, new.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_entries_ad AFTER DELETE ON memory_entries BEGIN
        INSERT INTO memory_entries_fts(memory_entries_fts, rowid, key, value, tags)
        VALUES ('delete', old.rowid, old.key, old.value, old.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_entries_au AFTER UPDATE ON memory_entries BEGIN
        INSERT INTO memory_entries_fts(memory_entries_fts, rowid, key, value, tags)
        VALUES ('delete', old.rowid, old.key, old.value, old.tags);
        INSERT INTO memory_entries_fts(rowid, key, value, tags)
        VALUES (new.rowid, new.key, new.value, new.tags);
      END;
    `,
  },
])
