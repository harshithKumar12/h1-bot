import type { RunId } from '../types/ids.js'

/**
 * Hard limits for one run (HX12). Every field is optional; a missing field
 * means "no limit of that kind". Limits are checked before each step, so a
 * runaway loop is stopped before it spends again.
 */
export interface BudgetLimits {
  readonly maxTokens?: number
  readonly maxCostUsd?: number
  readonly maxWallClockMs?: number
  readonly maxToolCalls?: number
}

export interface BudgetUsage {
  readonly tokens?: number
  readonly costUsd?: number
  readonly wallClockMs?: number
  readonly toolCalls?: number
}

export type BudgetLimitName = keyof BudgetLimits

export type BudgetVerdict =
  | { readonly decision: 'ok'; readonly usage: BudgetUsage; readonly remaining: BudgetUsage }
  | {
      readonly decision: 'exceeded'
      readonly limit: BudgetLimitName
      readonly used: number
      readonly limitValue: number
      readonly usage: BudgetUsage
    }

/**
 * Durable budget ledger (HX12). `check` is called before every step; `consume`
 * records what the step actually spent. The ledger survives a restart so a
 * crash cannot reset a runaway loop.
 */
export interface BudgetPort {
  check(runId: RunId, usage?: BudgetUsage): Promise<BudgetVerdict>
  consume(runId: RunId, delta: BudgetUsage): Promise<BudgetUsage>
  limits(runId: RunId): Promise<BudgetLimits>
  usage(runId: RunId): Promise<BudgetUsage>
  /** Persist the limits for a run (called when the task starts). */
  configure(runId: RunId, limits: BudgetLimits, startedAt?: number): Promise<void>
}
