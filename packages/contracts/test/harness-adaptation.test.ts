import { describe, expect, test } from 'bun:test'
import {
  InMemoryApproval,
  InMemoryBudget,
  InMemoryCredentialBroker,
  InMemoryDelegation,
  InMemoryNotification,
  InMemoryPolicy,
  InMemoryProgress,
  InMemorySandbox,
  InMemoryTrigger,
  KNOWN_EVENT_TYPES,
  SQLITE_TABLES,
  type PolicyContext,
  type ToolCall,
} from '../src/index.js'

const ctx: PolicyContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'C:/work/bot_1',
  permissionLevel: 'workspace_write',
  autonomy: 'act_within_limits',
}

const read: ToolCall = { name: 'read_file', input: { path: 'notes.md' } }

describe('HX policy contract', () => {
  test('defaults to tier0 allow and records the decision', async () => {
    const policy = new InMemoryPolicy({ now: () => 1000 })
    const verdict = await policy.evaluate(read, ctx)
    expect(verdict.decision).toBe('allow')
    expect(verdict.decision === 'allow' && verdict.tier).toBe('tier0')
    expect(policy.decisions()).toHaveLength(1)
    expect(policy.decisions()[0]?.tool).toBe('read_file')
  })

  test('ask carries a complete request and dryRun bundles the Asks', async () => {
    const policy = new InMemoryPolicy({ defaultTier: 'tier2' })
    const verdict = await policy.evaluate({ name: 'network', input: {} }, ctx)
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.request.tier).toBe('tier2')
    expect(verdict.request.riskSummary.length).toBeGreaterThan(0)
    expect(verdict.request.proposedOutcome.length).toBeGreaterThan(0)

    const asks = await policy.dryRun(
      [{ title: 'email the customer', tools: ['network'] }, { title: 'read notes', tools: ['read_file'] }],
      ctx,
    )
    expect(asks).toHaveLength(2)
  })

  test('block is a distinct verdict, not an ask', async () => {
    const policy = new InMemoryPolicy()
    policy.setVerdict('shell', {
      decision: 'block',
      tier: 'tier4',
      reason: 'editing the policy is blocked',
      code: 'policy_tamper',
    })
    const verdict = await policy.evaluate({ name: 'shell', input: {} }, ctx)
    expect(verdict.decision).toBe('block')
    expect(verdict.decision === 'block' && verdict.code).toBe('policy_tamper')
  })
})

describe('HX durable approval contract', () => {
  test('create is idempotent on the key and resolve mints a scoped token', async () => {
    let now = 10_000
    const approvals = new InMemoryApproval({ now: () => now })
    const input = {
      taskId: 'task_1',
      botId: 'bot_1',
      runId: 'run_1',
      stepId: 'step_1',
      tool: 'network',
      args: { url: 'https://example.test/send' },
      argsHash: 'hash_1',
      tier: 'tier2' as const,
      riskSummary: 'sends an email',
      proposedOutcome: 'send one email',
      reason: 'customer message',
      mandatory: false,
      createdAt: now,
      expiresAt: now + 60_000,
      idempotencyKey: 'task_1:step_1:network',
    }
    const first = await approvals.create(input)
    const second = await approvals.create(input)
    expect(second.id).toBe(first.id)

    now += 1_000
    const decision = await approvals.resolve(first.id, 'approved', 'human:owner')
    expect(decision.outcome).toBe('approved')
    expect(decision.token?.tool).toBe('network')
    expect(decision.token?.argsHash).toBe('hash_1')
    expect(decision.token?.runId).toBe('run_1')
    expect(decision.token?.stepId).toBe('step_1')
    expect(decision.token?.approver).toBe('human:owner')
    expect((decision.token?.expiresAt ?? 0) > now).toBe(true)
  })

  test('expire never approves, and escalate leaves the request open', async () => {
    let now = 0
    const approvals = new InMemoryApproval({ now: () => now })
    const request = await approvals.create({
      taskId: 'task_1',
      botId: 'bot_1',
      tool: 'network',
      args: {},
      argsHash: 'h',
      tier: 'tier3',
      riskSummary: 'payment',
      proposedOutcome: 'pay',
      reason: 'checkout',
      mandatory: true,
      createdAt: 0,
      expiresAt: 10,
      idempotencyKey: 'k',
    })
    const escalated = await approvals.escalate(request.id, 'no answer after 30m')
    expect(escalated.status).toBe('escalated')
    expect(escalated.escalationLevel).toBe(1)
    now = 100
    const expired = await approvals.expire(now)
    expect(expired).toHaveLength(1)
    expect(expired[0]?.status).toBe('expired')
    const stored = await approvals.get(request.id)
    expect(stored?.status).toBe('expired')
  })
})

describe('HX notification, budget and progress contracts', () => {
  test('a notification names the tool, risk and both actions', async () => {
    const notifier = new InMemoryNotification({ now: () => 5 })
    const deliveries = await notifier.send(
      {
        kind: 'approval.request',
        taskId: 'task_1',
        botId: 'bot_1',
        title: 'Approve sending 3 emails',
        body: 'The bot wants to email three customers.',
        tool: 'network',
        keyArgs: { host: 'mail.example.test' },
        riskSummary: 'tier2 customer message',
        requestId: 'apr_1',
        actions: [
          { id: 'approve', label: 'Approve' },
          { id: 'reject', label: 'Reject' },
        ],
        createdAt: 5,
      },
      ['desktop', 'inbox'],
    )
    expect(deliveries.map((item) => item.channel)).toEqual(['desktop', 'inbox'])
    expect(notifier.messages()[0]?.actions.map((action) => action.id)).toEqual(['approve', 'reject'])
  })

  test('budget check fails closed when a limit is passed', async () => {
    const budgets = new InMemoryBudget({ now: () => 0, limits: { maxToolCalls: 2 } })
    await budgets.configure('run_1', { maxToolCalls: 2 }, 0)
    expect((await budgets.check('run_1', { toolCalls: 2 })).decision).toBe('ok')
    const exceeded = await budgets.check('run_1', { toolCalls: 3 })
    expect(exceeded.decision).toBe('exceeded')
    expect(exceeded.decision === 'exceeded' && exceeded.limit).toBe('maxToolCalls')
  })

  test('progress refuses a stale write and keeps the plan', async () => {
    const progress = new InMemoryProgress()
    await progress.write({
      runId: 'run_1',
      taskId: 'task_1',
      plan: ['reply to Ada', 'file the refund'],
      openTodos: ['file the refund'],
      doneTodos: ['reply to Ada'],
      version: 2,
      updatedAt: 20,
    })
    await expect(
      progress.write({
        runId: 'run_1',
        taskId: 'task_1',
        plan: [],
        openTodos: [],
        doneTodos: [],
        version: 1,
        updatedAt: 10,
      }),
    ).rejects.toThrow('progress_version_stale')
    const current = await progress.read('run_1')
    expect(current?.plan).toHaveLength(2)
  })
})

describe('HX sandbox, credentials, delegation and triggers', () => {
  test('sandbox lifecycle keeps the same workspace', async () => {
    const sandboxes = new InMemorySandbox({ now: () => 1, snapshotDir: 'C:/snap' })
    const created = await sandboxes.create({ botId: 'bot_1', rootDir: 'C:/sandboxes' })
    expect(created.state).toBe('ready')
    const snapshot = await sandboxes.snapshot(created.id, 'before-send')
    expect(snapshot.sandboxId).toBe(created.id)
    const persisted = await sandboxes.persist(created.id)
    expect(persisted.workspaceDir).toBe(created.workspaceDir)
    await sandboxes.destroy(created.id)
    expect((await sandboxes.get(created.id))?.state).toBe('destroyed')
  })

  test('credential lease expires, revokes and scrubs', async () => {
    let now = 0
    const broker = new InMemoryCredentialBroker({
      secrets: { 'smtp/password': 'super-secret-value' },
      now: () => now,
      defaultTtlMs: 1_000,
    })
    const lease = await broker.lease('smtp/password', {
      botId: 'bot_1',
      taskId: 'task_1',
      tool: 'network',
      purpose: 'send email',
    })
    expect(await broker.secret(lease.leaseId)).toBe('super-secret-value')
    expect(broker.scrub('token super-secret-value here')).toBe('token [redacted] here')
    now = 2_000
    await expect(broker.secret(lease.leaseId)).rejects.toThrow('lease_expired')
    const second = await broker.lease('smtp/password', {
      botId: 'bot_1',
      taskId: 'task_1',
      tool: 'network',
      purpose: 'send email',
    })
    await broker.revokeTask('task_1')
    await expect(broker.secret(second.leaseId)).rejects.toThrow('lease_revoked')
  })

  test('delegation narrows tools and surfaces child approvals to the owner', async () => {
    const approvals = new InMemoryApproval()
    const delegation = new InMemoryDelegation({ approvals })
    const child = await delegation.spawn({
      parentTaskId: 'task_parent',
      botId: 'bot_1',
      goal: 'draft the reply',
      allowedTools: ['read_file', 'write_file'],
      maxRiskTier: 'tier1',
      approvalOwner: 'human:owner',
    })
    expect(child.allowedTools).toEqual(['read_file', 'write_file'])
    expect(child.maxRiskTier).toBe('tier1')
    expect(await delegation.children('task_parent')).toHaveLength(1)
    expect(await delegation.approvals(child.taskId)).toEqual([])
  })

  test('the same trigger event never spawns a second run', async () => {
    let count = 0
    const trigger = new InMemoryTrigger({
      onEvent: () => ({ kind: 'started', taskId: `task_${(count += 1)}`, runId: `run_${count}` }),
    })
    const event = { source: 'webhook' as const, eventId: 'evt-1', occurredAt: 10 }
    expect((await trigger.signal(event)).kind).toBe('started')
    const again = await trigger.signal(event)
    expect(again.kind).toBe('duplicate')
    expect(count).toBe(1)
  })
})

describe('HX contract surface', () => {
  test('event types and table names are registered', () => {
    for (const type of [
      'approval.requested',
      'approval.decided',
      'approval.expired',
      'approval.escalated',
      'notification.sent',
      'budget.exceeded',
      'run.paused',
      'run.resumed',
      'progress.updated',
      'policy.decision',
      'audit.model_call',
      'trigger.deduplicated',
      'delegation.started',
    ]) {
      expect(KNOWN_EVENT_TYPES).toContain(type as never)
    }
    for (const table of [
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
    ]) {
      expect(SQLITE_TABLES).toContain(table as never)
    }
  })
})
