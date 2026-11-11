import { RISK_TIERS, isRiskTier } from '@h1bot/contracts'
import type {
  AutonomyLevel,
  BotId,
  DelegatedChild,
  DelegationSpec,
  RiskTier,
  TaskId,
} from '@h1bot/contracts'
import type { SqliteConnection } from './durable-trigger-router.js'
import { AutomationError } from './errors.js'
import { newId } from './util.js'

/**
 * Child agents (HX13).
 *
 * A delegation narrows the parent's authority: the child may use only an
 * allow-listed subset of tools, may never be granted a risk tier above the
 * parent's, and its approvals always surface to the parent's human. Delegating
 * returns as soon as the child task exists — the parent observes it through
 * `childStatus`, never by blocking on a promise.
 */

export type DelegationChildStatus =
  | 'running'
  | 'waiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'unknown'

/** The persisted delegation. `id` is the row key; `childTaskId` is the child. */
export interface DelegationRecord {
  readonly id: string
  readonly parentTaskId: TaskId
  readonly childTaskId: TaskId
  readonly botId: BotId
  readonly allowedTools: readonly string[]
  readonly maxRiskTier: RiskTier
  readonly approvalOwner: string
  readonly createdAt: number
}

/** Persistence seam for the runtime's `delegations` table. */
export interface DelegationStore {
  save(record: DelegationRecord): void
  get(childTaskId: TaskId): DelegationRecord | undefined
  listByParent(parentTaskId: TaskId): readonly DelegationRecord[]
}

export class InMemoryDelegationStore implements DelegationStore {
  private readonly byChild = new Map<TaskId, DelegationRecord>()

  save(record: DelegationRecord): void {
    if (this.byChild.has(record.childTaskId)) {
      throw new AutomationError('already_exists', `A delegation already exists for ${record.childTaskId}`)
    }
    this.byChild.set(record.childTaskId, record)
  }

  get(childTaskId: TaskId): DelegationRecord | undefined {
    return this.byChild.get(childTaskId)
  }

  listByParent(parentTaskId: TaskId): readonly DelegationRecord[] {
    // Map preserves insertion order, which is creation order.
    return [...this.byChild.values()].filter((record) => record.parentTaskId === parentTaskId)
  }
}

interface DelegationRow {
  readonly id?: unknown
  readonly parent_task_id?: unknown
  readonly child_task_id?: unknown
  readonly bot_id?: unknown
  readonly allowed_tools?: unknown
  readonly max_risk_tier?: unknown
  readonly approval_owner?: unknown
  readonly created_at?: unknown
}

function toDelegationRecord(value: unknown): DelegationRecord {
  const row = (value ?? {}) as DelegationRow
  let tools: unknown = row.allowed_tools
  if (typeof tools === 'string') {
    try {
      tools = JSON.parse(tools)
    } catch {
      tools = undefined
    }
  }
  if (
    typeof row.id !== 'string' ||
    typeof row.parent_task_id !== 'string' ||
    typeof row.child_task_id !== 'string' ||
    typeof row.bot_id !== 'string' ||
    typeof row.approval_owner !== 'string' ||
    typeof row.created_at !== 'number' ||
    !isRiskTier(row.max_risk_tier) ||
    !Array.isArray(tools) ||
    !tools.every((tool) => typeof tool === 'string')
  ) {
    throw new AutomationError('invalid_definition', 'A delegations row is malformed')
  }
  return {
    id: row.id,
    parentTaskId: row.parent_task_id,
    childTaskId: row.child_task_id,
    botId: row.bot_id,
    allowedTools: tools as string[],
    maxRiskTier: row.max_risk_tier,
    approvalOwner: row.approval_owner,
    createdAt: row.created_at,
  }
}

/** Durable delegations over the runtime's `delegations` table. */
export class SqliteDelegationStore implements DelegationStore {
  private readonly db: SqliteConnection

  constructor(db: SqliteConnection) {
    this.db = db
    // Idempotent: migration 0008 normally creates this table.
    this.db.exec(`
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
    `)
  }

  save(record: DelegationRecord): void {
    this.db
      .prepare(
        `INSERT INTO delegations
           (id, parent_task_id, child_task_id, bot_id, allowed_tools, max_risk_tier, approval_owner, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.parentTaskId,
        record.childTaskId,
        record.botId,
        JSON.stringify(record.allowedTools),
        record.maxRiskTier,
        record.approvalOwner,
        record.createdAt,
      )
  }

  get(childTaskId: TaskId): DelegationRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT id, parent_task_id, child_task_id, bot_id, allowed_tools, max_risk_tier, approval_owner, created_at
         FROM delegations WHERE child_task_id = ?`,
      )
      .get(childTaskId)
    return row === null || row === undefined ? undefined : toDelegationRecord(row)
  }

  listByParent(parentTaskId: TaskId): readonly DelegationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, parent_task_id, child_task_id, bot_id, allowed_tools, max_risk_tier, approval_owner, created_at
         FROM delegations WHERE parent_task_id = ? ORDER BY created_at ASC`,
      )
      .all(parentTaskId)
    return rows.map(toDelegationRecord)
  }
}

/** What the task factory needs to create the child's durable task. */
export interface DelegationTaskRequest {
  readonly parentTaskId: TaskId
  readonly botId: BotId
  readonly goal: string
  readonly instructions?: string
  readonly workspaceDir?: string
  readonly autonomy?: AutonomyLevel
  readonly allowedTools: readonly string[]
  readonly maxRiskTier: RiskTier
  readonly approvalOwner: string
}

/**
 * Creates child tasks and reads their state. It is a factory, not a waiter:
 * nothing returned here settles when the child finishes.
 */
export interface DelegationTaskFactory {
  createChildTask(request: DelegationTaskRequest): Promise<{ readonly taskId: TaskId }>
  childStatus(taskId: TaskId): Promise<DelegationChildStatus>
}

/** The authority a parent already holds. */
export interface ParentTaskScope {
  readonly allowedTools: readonly string[]
  readonly maxRiskTier: RiskTier
  readonly approvalOwner: string
}

/** Resolves the scope of a task that is not itself a delegated child. */
export interface ParentScopeResolver {
  scopeOf(taskId: TaskId): ParentTaskScope | undefined
}

/** The narrowed view a child's policy gate enforces. */
export interface ChildPolicy {
  readonly taskId: TaskId
  readonly parentTaskId: TaskId
  readonly botId: BotId
  /** The child's complete tool allow-list; anything else is denied. */
  readonly allowedTools: ReadonlySet<string>
  readonly maxRiskTier: RiskTier
  readonly approvalOwner: string
}

export interface DelegationServiceOptions {
  readonly taskFactory: DelegationTaskFactory
  readonly parentScope: ParentScopeResolver
  readonly store?: DelegationStore
  readonly now?: () => number
  readonly idFactory?: () => string
}

/** Contracts ordering, never string comparison. */
function tierRank(tier: RiskTier): number {
  const rank = RISK_TIERS.indexOf(tier)
  if (rank < 0) {
    throw new AutomationError('invalid_definition', `${tier} is not a known risk tier`)
  }
  return rank
}

export class DelegationService {
  private readonly taskFactory: DelegationTaskFactory
  private readonly parentScope: ParentScopeResolver
  private readonly store: DelegationStore
  private readonly now: () => number
  private readonly idFactory: () => string

  constructor(options: DelegationServiceOptions) {
    this.taskFactory = options.taskFactory
    this.parentScope = options.parentScope
    this.store = options.store ?? new InMemoryDelegationStore()
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (() => newId('dlg'))
  }

  /**
   * Create the child task, record the narrowing, and return without waiting for
   * the child to run. A child that asks for more than its parent holds is
   * refused before any task exists.
   */
  async delegate(spec: DelegationSpec): Promise<DelegatedChild> {
    const parent = this.parentScopeOf(spec.parentTaskId)
    if (!parent) {
      throw new AutomationError('not_found', `No policy is known for parent task ${spec.parentTaskId}`, {
        parentTaskId: spec.parentTaskId,
      })
    }
    this.assertWithinParent(spec, parent)

    const createdAt = this.now()
    const approvalOwner = parent.approvalOwner
    const { taskId } = await this.taskFactory.createChildTask({
      parentTaskId: spec.parentTaskId,
      botId: spec.botId,
      goal: spec.goal,
      ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
      ...(spec.workspaceDir === undefined ? {} : { workspaceDir: spec.workspaceDir }),
      ...(spec.autonomy === undefined ? {} : { autonomy: spec.autonomy }),
      allowedTools: [...spec.allowedTools],
      maxRiskTier: spec.maxRiskTier,
      approvalOwner,
    })

    const allowedTools = Object.freeze([...spec.allowedTools])
    this.store.save(
      Object.freeze({
        id: this.idFactory(),
        parentTaskId: spec.parentTaskId,
        childTaskId: taskId,
        botId: spec.botId,
        allowedTools,
        maxRiskTier: spec.maxRiskTier,
        approvalOwner,
        createdAt,
      }),
    )

    return {
      taskId,
      parentTaskId: spec.parentTaskId,
      botId: spec.botId,
      allowedTools,
      maxRiskTier: spec.maxRiskTier,
      approvalOwner,
      createdAt,
    }
  }

  /** The narrowed policy a child's gate enforces; undefined for non-children. */
  policyFor(childTaskId: TaskId): ChildPolicy | undefined {
    const record = this.store.get(childTaskId)
    if (!record) return undefined
    return {
      taskId: record.childTaskId,
      parentTaskId: record.parentTaskId,
      botId: record.botId,
      allowedTools: new Set(record.allowedTools),
      maxRiskTier: record.maxRiskTier,
      approvalOwner: record.approvalOwner,
    }
  }

  /** Every child approval belongs to the parent's human, by construction. */
  approvalOwner(childTaskId: TaskId): string | undefined {
    return this.store.get(childTaskId)?.approvalOwner
  }

  /** Poll/observe the child. This never blocks on the child's completion. */
  async childStatus(childTaskId: TaskId): Promise<DelegationChildStatus> {
    if (!this.store.get(childTaskId)) return 'unknown'
    return this.taskFactory.childStatus(childTaskId)
  }

  /**
   * A delegated parent is itself narrowed, so a grandchild is measured against
   * its parent's row, never against the root's wider scope.
   */
  private parentScopeOf(taskId: TaskId): ParentTaskScope | undefined {
    const delegated = this.store.get(taskId)
    if (delegated) {
      return {
        allowedTools: delegated.allowedTools,
        maxRiskTier: delegated.maxRiskTier,
        approvalOwner: delegated.approvalOwner,
      }
    }
    return this.parentScope.scopeOf(taskId)
  }

  private assertWithinParent(spec: DelegationSpec, parent: ParentTaskScope): void {
    if (tierRank(spec.maxRiskTier) > tierRank(parent.maxRiskTier)) {
      throw new AutomationError(
        'delegation_denied',
        `A child cannot be granted ${spec.maxRiskTier} when the parent holds ${parent.maxRiskTier}`,
        { requested: spec.maxRiskTier, parent: parent.maxRiskTier },
      )
    }

    const parentTools = new Set(parent.allowedTools)
    const extra = spec.allowedTools.filter((tool) => !parentTools.has(tool))
    if (extra.length > 0) {
      throw new AutomationError(
        'delegation_denied',
        `The child asks for tools the parent does not hold: ${extra.join(', ')}`,
        { tools: extra },
      )
    }

    if (spec.approvalOwner !== undefined && spec.approvalOwner !== parent.approvalOwner) {
      throw new AutomationError(
        'delegation_denied',
        'A child cannot designate a different approval owner than its parent',
        { requested: spec.approvalOwner, parent: parent.approvalOwner },
      )
    }
  }
}
