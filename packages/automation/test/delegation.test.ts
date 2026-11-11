import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { DelegationSpec } from '@h1bot/contracts'
import {
  DelegationService,
  InMemoryDelegationStore,
  SqliteDelegationStore,
  type DelegationChildStatus,
  type DelegationStore,
  type DelegationTaskFactory,
  type DelegationTaskRequest,
  type ParentScopeResolver,
  type ParentTaskScope,
} from '../src/index.js'

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
const PARENT = 'task_parent'
const PARENT_HUMAN = 'human_parent'

/**
 * `bun:sqlite` on Windows keeps a handle until unreferenced statements are
 * collected; force a collection so the temp directory can be removed now.
 */
function cleanup(dir: string): void {
  Bun.gc(true)
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
}

const PARENT_SCOPE: ParentTaskScope = {
  allowedTools: ['read_file', 'write_file', 'send_email'],
  maxRiskTier: 'tier3',
  approvalOwner: PARENT_HUMAN,
}

class FakeTaskFactory implements DelegationTaskFactory {
  readonly requests: DelegationTaskRequest[] = []
  readonly statuses = new Map<string, DelegationChildStatus>()
  private sequence = 0

  async createChildTask(request: DelegationTaskRequest): Promise<{ readonly taskId: string }> {
    this.requests.push(request)
    this.sequence += 1
    const taskId = `task_child_${this.sequence}`
    this.statuses.set(taskId, 'running')
    return { taskId }
  }

  async childStatus(taskId: string): Promise<DelegationChildStatus> {
    return this.statuses.get(taskId) ?? 'unknown'
  }
}

function scopeResolver(scope: ParentTaskScope = PARENT_SCOPE): ParentScopeResolver {
  return {
    scopeOf: (taskId: string) => (taskId === PARENT ? scope : undefined),
  }
}

function setup(options: { store?: DelegationStore; scope?: ParentTaskScope } = {}) {
  const factory = new FakeTaskFactory()
  const store = options.store ?? new InMemoryDelegationStore()
  const service = new DelegationService({
    taskFactory: factory,
    parentScope: scopeResolver(options.scope),
    store,
    now: () => NOW,
  })
  return { factory, store, service }
}

function spec(overrides: Partial<DelegationSpec> = {}): DelegationSpec {
  return {
    parentTaskId: PARENT,
    botId: 'bot_child',
    goal: 'summarise the inbox',
    allowedTools: ['read_file'],
    maxRiskTier: 'tier2',
    ...overrides,
  }
}

describe('delegation', () => {
  test('the child is created with only the narrowed tools', async () => {
    const { service, factory } = setup()

    const child = await service.delegate(spec({ allowedTools: ['read_file', 'write_file'] }))

    expect(child.allowedTools).toEqual(['read_file', 'write_file'])
    expect(factory.requests).toHaveLength(1)
    expect(factory.requests[0]?.allowedTools).toEqual(['read_file', 'write_file'])

    const policy = service.policyFor(child.taskId)
    expect(policy).toBeDefined()
    expect(policy?.allowedTools.has('read_file')).toBe(true)
    expect(policy?.allowedTools.has('write_file')).toBe(true)
    expect(policy?.allowedTools.has('send_email')).toBe(false)
    expect(policy?.allowedTools.has('shell')).toBe(false)
  })

  test('a tool the parent does not hold is refused', async () => {
    const { service, factory } = setup()

    await expect(service.delegate(spec({ allowedTools: ['read_file', 'delete_database'] }))).rejects.toMatchObject(
      { code: 'delegation_denied' },
    )
    expect(factory.requests).toHaveLength(0)
  })

  test('a higher risk tier is refused', async () => {
    const { service, factory } = setup()

    await expect(service.delegate(spec({ maxRiskTier: 'tier4' }))).rejects.toMatchObject({
      code: 'delegation_denied',
    })
    expect(factory.requests).toHaveLength(0)
  })

  test('an equal risk tier is allowed and the policy reports it', async () => {
    const { service } = setup()

    const child = await service.delegate(spec({ maxRiskTier: 'tier3' }))
    expect(child.maxRiskTier).toBe('tier3')
    expect(service.policyFor(child.taskId)?.maxRiskTier).toBe('tier3')
  })

  test('the approval owner is the parent human and a child cannot override it', async () => {
    const { service } = setup()

    const child = await service.delegate(spec())
    expect(child.approvalOwner).toBe(PARENT_HUMAN)
    expect(service.approvalOwner(child.taskId)).toBe(PARENT_HUMAN)
    expect(service.policyFor(child.taskId)?.approvalOwner).toBe(PARENT_HUMAN)

    await expect(service.delegate(spec({ approvalOwner: 'someone_else' }))).rejects.toMatchObject({
      code: 'delegation_denied',
    })
  })

  test('delegate returns without waiting and childStatus reflects the child state', async () => {
    const { service, factory } = setup()

    const child = await service.delegate(spec())
    expect(await service.childStatus(child.taskId)).toBe('running')

    factory.statuses.set(child.taskId, 'waiting_approval')
    expect(await service.childStatus(child.taskId)).toBe('waiting_approval')

    factory.statuses.set(child.taskId, 'done')
    expect(await service.childStatus(child.taskId)).toBe('done')
    expect(await service.childStatus('task_never_delegated')).toBe('unknown')
  })

  test('a delegation is durable across a new service instance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'h1bot-delegation-'))
    const path = join(dir, 'runtime.db')
    let db: Database | undefined
    let reopenedDb: Database | undefined
    try {
      db = new Database(path, { create: true })
      const first = setup({ store: new SqliteDelegationStore(db) })
      const child = await first.service.delegate(spec({ allowedTools: ['read_file'], maxRiskTier: 'tier1' }))
      db.close()
      db = undefined

      reopenedDb = new Database(path, { create: true })
      const second = setup({ store: new SqliteDelegationStore(reopenedDb) })

      const policy = second.service.policyFor(child.taskId)
      expect(policy).toBeDefined()
      expect(policy?.parentTaskId).toBe(PARENT)
      expect(policy?.allowedTools.has('read_file')).toBe(true)
      expect(policy?.allowedTools.has('send_email')).toBe(false)
      expect(policy?.maxRiskTier).toBe('tier1')
      expect(second.service.approvalOwner(child.taskId)).toBe(PARENT_HUMAN)
    } finally {
      db?.close()
      reopenedDb?.close()
      cleanup(dir)
    }
  })

  test('a child of a child cannot widen scope back to the grandparent', async () => {
    const { service } = setup()

    const child = await service.delegate(spec({ allowedTools: ['read_file'], maxRiskTier: 'tier1' }))

    await expect(
      service.delegate(
        spec({ parentTaskId: child.taskId, allowedTools: ['read_file', 'send_email'], maxRiskTier: 'tier1' }),
      ),
    ).rejects.toMatchObject({ code: 'delegation_denied' })

    await expect(
      service.delegate(spec({ parentTaskId: child.taskId, allowedTools: ['read_file'], maxRiskTier: 'tier2' })),
    ).rejects.toMatchObject({ code: 'delegation_denied' })

    const grandchild = await service.delegate(
      spec({ parentTaskId: child.taskId, allowedTools: ['read_file'], maxRiskTier: 'tier1' }),
    )
    const policy = service.policyFor(grandchild.taskId)
    expect(policy?.parentTaskId).toBe(child.taskId)
    expect(policy?.allowedTools.has('send_email')).toBe(false)
    expect(policy?.approvalOwner).toBe(PARENT_HUMAN)
  })
})
