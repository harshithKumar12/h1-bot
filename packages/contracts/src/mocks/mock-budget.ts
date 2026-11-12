import type { BudgetLimits, BudgetPort, BudgetUsage, BudgetVerdict } from '../index.js'

export interface InMemoryBudgetOptions {
  readonly limits?: BudgetLimits
  readonly now?: () => number
}

function value(usage: BudgetUsage, key: keyof BudgetLimits): number {
  switch (key) {
    case 'maxTokens':
      return usage.tokens ?? 0
    case 'maxCostUsd':
      return usage.costUsd ?? 0
    case 'maxWallClockMs':
      return usage.wallClockMs ?? 0
    case 'maxToolCalls':
      return usage.toolCalls ?? 0
  }
}

/** Contract mock (HX12): durable-in-spirit ledger with a fake clock. */
export class InMemoryBudget implements BudgetPort {
  private readonly now: () => number
  private readonly perRun = new Map<
    string,
    { limits: BudgetLimits; usage: BudgetUsage; startedAt: number }
  >()
  private readonly defaultLimits: BudgetLimits

  constructor(options: InMemoryBudgetOptions = {}) {
    this.now = options.now ?? Date.now
    this.defaultLimits = options.limits ?? {}
  }

  async configure(runId: string, limits: BudgetLimits, startedAt?: number): Promise<void> {
    const current = this.perRun.get(runId)
    this.perRun.set(runId, {
      limits,
      usage: current?.usage ?? {},
      startedAt: startedAt ?? current?.startedAt ?? this.now(),
    })
  }

  async check(runId: string, usage?: BudgetUsage): Promise<BudgetVerdict> {
    const record = this.perRun.get(runId)
    const limits = record?.limits ?? this.defaultLimits
    const current: BudgetUsage = {
      ...(record === undefined ? {} : record.usage),
      ...(usage === undefined ? {} : usage),
      wallClockMs: usage?.wallClockMs ?? this.now() - (record?.startedAt ?? this.now()),
    }
    for (const key of Object.keys(limits) as (keyof BudgetLimits)[]) {
      const limitValue = limits[key]
      if (limitValue === undefined) continue
      const used = value(current, key)
      if (used > limitValue) {
        return { decision: 'exceeded', limit: key, used, limitValue, usage: current }
      }
    }
    return { decision: 'ok', usage: current, remaining: {} }
  }

  async consume(runId: string, delta: BudgetUsage): Promise<BudgetUsage> {
    const record = this.perRun.get(runId) ?? {
      limits: this.defaultLimits,
      usage: {},
      startedAt: this.now(),
    }
    const usage: BudgetUsage = {
      tokens: (record.usage.tokens ?? 0) + (delta.tokens ?? 0),
      costUsd: (record.usage.costUsd ?? 0) + (delta.costUsd ?? 0),
      wallClockMs: (record.usage.wallClockMs ?? 0) + (delta.wallClockMs ?? 0),
      toolCalls: (record.usage.toolCalls ?? 0) + (delta.toolCalls ?? 0),
    }
    this.perRun.set(runId, { ...record, usage })
    return usage
  }

  async limits(runId: string): Promise<BudgetLimits> {
    return this.perRun.get(runId)?.limits ?? this.defaultLimits
  }

  async usage(runId: string): Promise<BudgetUsage> {
    return this.perRun.get(runId)?.usage ?? {}
  }
}
