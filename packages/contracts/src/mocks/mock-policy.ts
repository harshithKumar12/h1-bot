import type {
  AskRequest,
  PolicyContext,
  PolicyDecisionRecord,
  PolicyPlanStep,
  PolicyPort,
  PolicyVerdict,
  ToolCall,
} from '../index.js'

export interface InMemoryPolicyOptions {
  readonly now?: () => number
  /** Default tier for calls with no scripted verdict. */
  readonly defaultTier?: PolicyVerdict['tier']
}

/**
 * Contract mock (HX2). Tests and the UI can use it until the real safety policy
 * lands; it records every decision exactly like the real port.
 */
export class InMemoryPolicy implements PolicyPort {
  private readonly now: () => number
  private readonly verdicts = new Map<string, PolicyVerdict>()
  private readonly log: PolicyDecisionRecord[] = []
  private readonly defaultTier: PolicyVerdict['tier']

  constructor(options: InMemoryPolicyOptions = {}) {
    this.now = options.now ?? Date.now
    this.defaultTier = options.defaultTier ?? 'tier0'
  }

  setVerdict(tool: string, verdict: PolicyVerdict): void {
    this.verdicts.set(tool, verdict)
  }

  async evaluate(call: ToolCall, ctx: PolicyContext): Promise<PolicyVerdict> {
    const verdict: PolicyVerdict =
      this.verdicts.get(call.name) ??
      (this.defaultTier === 'tier0'
        ? { decision: 'allow', tier: 'tier0', reason: 'mock tier0 read', autoApproved: true }
        : {
            decision: 'ask',
            tier: this.defaultTier,
            request: {
              tier: this.defaultTier,
              tool: call.name,
              argsHash: 'mock',
              riskSummary: 'mock risk',
              proposedOutcome: 'mock outcome',
              reason: 'mock ask',
              mandatory: this.defaultTier === 'tier3' || this.defaultTier === 'tier4',
              category: 'unknown',
            },
          })
    this.log.push({
      at: this.now(),
      botId: ctx.botId,
      taskId: ctx.taskId,
      tool: call.name,
      argsHash: 'mock',
      tier: verdict.tier,
      decision: verdict.decision,
      reason: verdict.decision === 'ask' ? verdict.request.reason : verdict.reason,
      autoApproved: verdict.decision === 'allow' ? verdict.autoApproved : false,
    })
    return verdict
  }

  async dryRun(plan: readonly PolicyPlanStep[], ctx: PolicyContext): Promise<readonly AskRequest[]> {
    const asks: AskRequest[] = []
    for (const step of plan) {
      const calls = step.calls ?? (step.tools ?? []).map((name) => ({ name, input: {} }))
      for (const call of calls) {
        const verdict = await this.evaluate(call, ctx)
        if (verdict.decision === 'ask') asks.push(verdict.request)
      }
    }
    return asks
  }

  decisions(): readonly PolicyDecisionRecord[] {
    return [...this.log]
  }
}
