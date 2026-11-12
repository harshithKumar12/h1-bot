import { describe, expect, test } from 'bun:test'
import { FatalError, hashToolArgs } from '@h1bot/contracts'
import type {
  AskRequest,
  AutonomyLevel,
  PolicyContext,
  PolicyDecisionRecord,
  PolicyPlanStep,
  PolicyPort,
  PolicyVerdict,
  StandingApprovalRef,
  ToolCall,
} from '@h1bot/contracts'
import { PolicyPermissionGate } from '../src/permissions/policy-gate.js'

const context = {
  botId: 'bot_gate',
  taskId: 'task_gate',
  workspaceDir: 'D:/work/ws',
  level: 'workspace_write' as const,
}

/** Records the policy context so the test can prove what the gate read. */
class RecordingPolicy implements PolicyPort {
  readonly seen: PolicyContext[] = []
  verdict: PolicyVerdict = { decision: 'allow', tier: 'tier0', reason: 'read only', autoApproved: true }

  async evaluate(_call: ToolCall, ctx: PolicyContext): Promise<PolicyVerdict> {
    this.seen.push(ctx)
    return this.verdict
  }

  async dryRun(_plan: readonly PolicyPlanStep[], _ctx: PolicyContext): Promise<readonly AskRequest[]> {
    return []
  }

  decisions(): readonly PolicyDecisionRecord[] {
    return []
  }
}

function ask(): PolicyVerdict {
  return {
    decision: 'ask',
    tier: 'tier2',
    request: {
      tier: 'tier2',
      tool: 'send_email',
      argsHash: hashToolArgs({ to: 'a@b.c' }),
      riskSummary: 'Send a message',
      proposedOutcome: 'Send the message',
      reason: 'Messaging asks by default',
      mandatory: false,
      category: 'messaging',
    },
  }
}

describe('policy-backed permission gate (F1/F4)', () => {
  test('allow, deny and ask map one-to-one and the context comes from the call', async () => {
    const policy = new RecordingPolicy()
    const standing: StandingApprovalRef[] = [
      { id: 'sa_1', tool: 'send_email', argsHash: 'abc', tier: 'tier2', expiresAt: 9_000, uses: 0, maxUses: 1 },
    ]
    const autonomy: AutonomyLevel = 'draft_and_wait'
    const gate = new PolicyPermissionGate({
      policy,
      autonomyFor: () => autonomy,
      standingApprovalsFor: () => standing,
    })
    const call: ToolCall = { name: 'read_file', input: { path: 'a.txt' } }

    expect(await gate.check(context, call)).toBe('allow')
    expect(policy.seen[0]).toMatchObject({
      botId: 'bot_gate',
      taskId: 'task_gate',
      workspaceDir: 'D:/work/ws',
      permissionLevel: 'workspace_write',
      autonomy: 'draft_and_wait',
      standingApprovals: standing,
    })

    policy.verdict = { decision: 'block', tier: 'tier4', reason: 'system path', code: 'block_system_path' }
    expect(await gate.check(context, call)).toBe('deny')

    policy.verdict = ask()
    expect(await gate.check(context, { name: 'send_email', input: { to: 'a@b.c' } })).toBe('ask')
    expect(policy.seen).toHaveLength(3)
  })

  test('an ask fails closed instead of holding a promise for a human', async () => {
    const gate = new PolicyPermissionGate({
      policy: new RecordingPolicy(),
      autonomyFor: () => 'act_within_limits',
    })
    const error = await gate
      .requestApproval(context, { name: 'send_email', input: null }, 'Tool call send_email requires approval')
      .catch((caught: unknown) => caught as FatalError)

    expect(error).toBeInstanceOf(FatalError)
    expect(error).toMatchObject({ code: 'approval_required' })
    expect(error.details).toMatchObject({ tool: 'send_email', taskId: 'task_gate' })
  })
})
