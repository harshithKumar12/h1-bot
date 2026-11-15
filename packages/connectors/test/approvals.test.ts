import { describe, expect, test } from 'bun:test'
import {
  ConnectorLoop,
  DenyAllNudgeApprovals,
  NUDGE_ACTION_TIERS,
  NudgeTierPolicy,
  RecordingNudgeApprovals,
  tierForAction,
  type Nudge,
  type NudgeAction,
  type NudgeActionExecutor,
} from '../src/index.js'

const START_TASK: NudgeAction = {
  kind: 'start_task',
  label: 'Prepare for this meeting',
  goal: 'Prepare for "Q3 planning review"',
}

function sampleNudge(action?: NudgeAction): Nudge {
  return {
    id: 'ndg_test',
    ruleId: 'meeting-without-prep',
    connectorId: 'calendar-main',
    priority: 'high',
    title: 'Prep for "Q3 planning review"',
    body: 'Starts in 45 minutes.',
    createdAt: 1_000,
    sourceItemIds: ['evt_1'],
    dedupeKey: 'meeting-prep:calendar-main:evt_1',
    ...(action === undefined ? {} : { action }),
  }
}

interface ExecutorSpy extends NudgeActionExecutor {
  readonly calls: { action: NudgeAction; decidedBy: string; tier: string }[]
}

function executorSpy(fail = false): ExecutorSpy {
  const calls: { action: NudgeAction; decidedBy: string; tier: string }[] = []
  return {
    calls,
    async execute(action, context) {
      calls.push({ action, decidedBy: context.decidedBy, tier: context.tier })
      return fail ? { ok: false, error: 'task_start_failed' } : { ok: true, result: { taskId: 'task_1' } }
    },
  }
}

describe('the tier table', () => {
  test('actions are classified by data, with connector writes hard-blocked', () => {
    expect(NUDGE_ACTION_TIERS).toEqual({
      start_task: 'tier2',
      draft_reply: 'tier2',
      connector_write: 'tier4',
    })
    expect(tierForAction('start_task')).toBe('tier2')
  })

  test('the autonomy ladder decides who asks', () => {
    const suggest = new NudgeTierPolicy({ autonomy: 'suggest_only' })
    expect(suggest.decide('start_task')).toMatchObject({ allowed: false, requiresApproval: false })

    const draft = new NudgeTierPolicy({ autonomy: 'draft_and_wait' })
    expect(draft.decide('start_task')).toMatchObject({ allowed: true, requiresApproval: true })

    const limited = new NudgeTierPolicy()
    expect(limited.autonomy).toBe('act_within_limits')
    expect(limited.decide('start_task')).toMatchObject({ allowed: true, requiresApproval: true })

    const report = new NudgeTierPolicy({ autonomy: 'act_and_report' })
    expect(report.decide('start_task')).toMatchObject({ allowed: true, requiresApproval: false })

    for (const policy of [suggest, draft, limited, report]) {
      expect(policy.decide('connector_write')).toMatchObject({
        tier: 'tier4',
        allowed: false,
        requiresApproval: false,
      })
    }
  })
})

describe('acting on a nudge', () => {
  test('an informational nudge has nothing to act on', async () => {
    const loop = new ConnectorLoop({ flags: { connectors: true }, now: () => 2_000 })
    await loop.inbox.put(sampleNudge())
    expect(await loop.act('ndg_test')).toMatchObject({ executed: false, reason: 'no_action' })
  })

  test('suggest_only refuses every action', async () => {
    const executor = executorSpy()
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      tierPolicy: { autonomy: 'suggest_only' },
      executor,
      approvals: new RecordingNudgeApprovals('approved'),
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: false,
      reason: 'actions_disabled',
      tier: 'tier2',
    })
    expect(executor.calls).toHaveLength(0)
  })

  test('a connector write is blocked even with an approving human', async () => {
    const executor = executorSpy()
    const approvals = new RecordingNudgeApprovals('approved')
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor,
      approvals,
      tierPolicy: { autonomy: 'act_and_report' },
    })
    await loop.inbox.put(sampleNudge({ kind: 'connector_write', label: 'Archive the thread' }))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: false,
      reason: 'read_only_violation',
      tier: 'tier4',
    })
    expect(approvals.requests).toHaveLength(0)
    expect(executor.calls).toHaveLength(0)
  })

  test('fail closed when no approval surface is wired', async () => {
    const executor = executorSpy()
    const loop = new ConnectorLoop({ flags: { connectors: true }, now: () => 2_000, executor })
    await loop.inbox.put(sampleNudge(START_TASK))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: false,
      reason: 'approval_unavailable',
    })
    expect(executor.calls).toHaveLength(0)
  })

  test('the executor is checked before a human is asked', async () => {
    const approvals = new RecordingNudgeApprovals('approved')
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      approvals,
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: false,
      reason: 'action_executor_missing',
    })
    expect(approvals.requests).toHaveLength(0)
  })

  test('a rejected approval records the refusal and executes nothing', async () => {
    const executor = executorSpy()
    const approvals = new RecordingNudgeApprovals('rejected')
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor,
      approvals,
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    const result = await loop.act('ndg_test')
    expect(result).toMatchObject({ executed: false, approvalStatus: 'rejected' })
    expect(executor.calls).toHaveLength(0)
    expect((await loop.inbox.get('ndg_test'))?.status).toBe('rejected')
    expect(approvals.requests[0]).toMatchObject({
      nudgeId: 'ndg_test',
      connectorId: 'calendar-main',
      tier: 'tier2',
      expiresAt: 2_000 + 15 * 60_000,
    })
  })

  test('an approved action executes exactly once with the approver recorded', async () => {
    const executor = executorSpy()
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor,
      approvals: new RecordingNudgeApprovals('approved', { decidedBy: 'user:ada' }),
    })
    await loop.inbox.put(sampleNudge(START_TASK))

    const first = await loop.act('ndg_test')
    expect(first).toMatchObject({
      executed: true,
      tier: 'tier2',
      approvalStatus: 'approved',
      result: { taskId: 'task_1' },
    })
    expect(executor.calls).toHaveLength(1)
    expect(executor.calls[0]?.decidedBy).toBe('user:ada')
    expect((await loop.inbox.get('ndg_test'))?.status).toBe('acted')

    expect(await loop.act('ndg_test')).toMatchObject({ executed: false, reason: 'already_acted' })
    expect(executor.calls).toHaveLength(1)
  })

  test('act_and_report executes without asking and still records the action', async () => {
    const executor = executorSpy()
    const approvals = new RecordingNudgeApprovals('rejected')
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor,
      approvals,
      tierPolicy: { autonomy: 'act_and_report' },
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: true,
      approvalStatus: 'not_required',
    })
    expect(approvals.requests).toHaveLength(0)
    expect((await loop.inbox.get('ndg_test'))?.status).toBe('acted')
  })

  test('an executor failure leaves the nudge open and reports the failure', async () => {
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor: executorSpy(true),
      approvals: new RecordingNudgeApprovals('approved'),
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    expect(await loop.act('ndg_test')).toMatchObject({
      executed: false,
      reason: 'task_start_failed',
    })
    expect((await loop.inbox.get('ndg_test'))?.status).toBe('unread')
  })

  test('a dismissed nudge is closed and an unknown id is a typed error', async () => {
    const loop = new ConnectorLoop({ flags: { connectors: true }, now: () => 2_000 })
    await loop.inbox.put(sampleNudge(START_TASK))
    await loop.inbox.dismiss('ndg_test')
    expect(await loop.act('ndg_test')).toMatchObject({ executed: false, reason: 'nudge_closed' })
    await expect(loop.act('ndg_missing')).rejects.toThrow('No nudge with that id')
  })

  test('the default approver denies, so a misconfigured host cannot act', async () => {
    const executor = executorSpy()
    const loop = new ConnectorLoop({
      flags: { connectors: true },
      now: () => 2_000,
      executor,
      approvals: new DenyAllNudgeApprovals(() => 2_000),
    })
    await loop.inbox.put(sampleNudge(START_TASK))
    const result = await loop.act('ndg_test')
    expect(result).toMatchObject({ executed: false, approvalStatus: 'rejected' })
    expect(executor.calls).toHaveLength(0)
  })
})
