import type {
  AutomationPersistence,
  TaskTemplate,
  TriggerDefinition,
  WorkflowDefinition,
} from '@h1bot/automation'
import type { RuntimeDatabase } from '@h1bot/runtime'

const WORKFLOW_COLUMNS = 'id, account_id, data, created_at, updated_at'
const TRIGGER_COLUMNS = 'id, workflow_id, data, enabled, created_at, updated_at'
const TEMPLATE_COLUMNS = 'id, category, data, created_at, updated_at'

function parseRow<T>(data: string): T | null {
  try {
    return JSON.parse(data) as T
  } catch {
    return null
  }
}

function rowsOf<T>(rows: readonly { readonly data: string }[]): T[] {
  const out: T[] = []
  for (const row of rows) {
    const value = parseRow<T>(row.data)
    if (value !== null) out.push(value)
  }
  return out
}

/**
 * SQLite-backed `AutomationPersistence` (S7b).
 *
 * The runtime owns the database and the forward-only migrations; this adapter
 * only reads and writes the `automation_*` tables through the synchronous
 * handle. Writes are small and happen on user actions, so no batching is
 * needed; every mutation is committed before the HTTP response is sent.
 */
export class SqliteAutomationStore implements AutomationPersistence {
  constructor(
    private readonly db: RuntimeDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  loadWorkflows(): WorkflowDefinition[] {
    return rowsOf<WorkflowDefinition>(
      this.db.all<{ data: string }>(`SELECT ${WORKFLOW_COLUMNS} FROM automation_workflows ORDER BY created_at ASC`),
    )
  }

  saveWorkflow(workflow: WorkflowDefinition): void {
    this.db.run(
      `INSERT INTO automation_workflows (${WORKFLOW_COLUMNS}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         account_id = excluded.account_id,
         data = excluded.data,
         updated_at = excluded.updated_at`,
      [workflow.id, workflow.accountId, JSON.stringify(workflow), workflow.createdAt, workflow.updatedAt],
    )
  }

  deleteWorkflow(id: string): void {
    this.db.run('DELETE FROM automation_workflows WHERE id = ?', [id])
  }

  loadTriggers(): TriggerDefinition[] {
    return rowsOf<TriggerDefinition>(
      this.db.all<{ data: string }>(`SELECT ${TRIGGER_COLUMNS} FROM automation_triggers ORDER BY created_at ASC`),
    )
  }

  saveTrigger(trigger: TriggerDefinition): void {
    this.db.run(
      `INSERT INTO automation_triggers (${TRIGGER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         workflow_id = excluded.workflow_id,
         data = excluded.data,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      [
        trigger.id,
        trigger.workflowId,
        JSON.stringify(trigger),
        trigger.enabled ? 1 : 0,
        trigger.createdAt,
        trigger.updatedAt,
      ],
    )
  }

  deleteTrigger(id: string): void {
    this.db.run('DELETE FROM automation_triggers WHERE id = ?', [id])
  }

  loadTemplates(): TaskTemplate[] {
    return rowsOf<TaskTemplate>(
      this.db.all<{ data: string }>(`SELECT ${TEMPLATE_COLUMNS} FROM automation_templates ORDER BY created_at ASC`),
    )
  }

  saveTemplate(template: TaskTemplate): void {
    const now = this.now()
    this.db.run(
      `INSERT INTO automation_templates (${TEMPLATE_COLUMNS}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         category = excluded.category,
         data = excluded.data,
         updated_at = excluded.updated_at`,
      [template.id, template.category ?? null, JSON.stringify(template), now, now],
    )
  }

  deleteTemplate(id: string): void {
    this.db.run('DELETE FROM automation_templates WHERE id = ?', [id])
  }
}
