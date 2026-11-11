import { FatalError, type BudgetUsage, type RunId, type TaskId } from '@h1bot/contracts'
import type { StepContext, StepOutcome, StepRunner } from '@h1bot/runtime'
import { DurableBudgetStore } from '../../runtime/src/budgets/durable-budget.js'

export interface BudgetedStepRunnerOptions {
  /**
   * Budget rows are keyed by task, not by run attempt: a restart or a retry
   * must keep spending against the same ledger. Pass a custom mapping when a
   * caller wants one ledger per task-and-phase instead.
   */
  readonly runIdFor?: (taskId: TaskId) => RunId
  /** What each tool call is assumed to spend. Defaults to one call. */
  readonly perToolCall?: BudgetUsage
}

const ONE_CALL: BudgetUsage = { toolCalls: 1 }

/**
 * Wraps a step runner so every tool call is checked against the durable budget
 * ledger before it runs and charged after it succeeds (HX12).
 *
 * The runtime has no `BudgetPort` seam of its own, so enforcement lives here,
 * around `StepContext.callTool`. Because the ledger is SQLite and the run key is
 * the task id, a crashed or restarted process resumes with the same counters;
 * a runaway 100-iteration loop cannot reset its budget by restarting.
 *
 * Exceeding a limit fails the step closed with `FatalError` code
 * `budget_exceeded` — retrying would only burn the same limit again.
 */
export class BudgetedStepRunner implements StepRunner {
  private readonly inner: StepRunner
  private readonly budget: DurableBudgetStore
  private readonly runIdFor: (taskId: TaskId) => RunId
  private readonly perToolCall: BudgetUsage

  constructor(
    inner: StepRunner,
    budget: DurableBudgetStore,
    options: BudgetedStepRunnerOptions = {},
  ) {
    this.inner = inner
    this.budget = budget
    this.runIdFor = options.runIdFor ?? ((taskId) => taskId)
    this.perToolCall = options.perToolCall ?? ONE_CALL
  }

  async run(context: StepContext, signal: AbortSignal): Promise<StepOutcome> {
    const runId = this.runIdFor(context.task.id)
    const limited: StepContext = {
      ...context,
      callTool: async (call, options) => {
        const verdict = await this.budget.check(runId, this.perToolCall)
        if (verdict.decision === 'exceeded') {
          throw new FatalError(
            `Budget exceeded: ${verdict.limit} (${verdict.used}/${verdict.limitValue})`,
            {
              code: 'budget_exceeded',
              details: {
                limit: verdict.limit,
                used: verdict.used,
                limitValue: verdict.limitValue,
                usage: verdict.usage,
              },
            },
          )
        }
        const result = await context.callTool(call, options)
        await this.budget.consume(runId, this.perToolCall)
        return result
      },
    }
    return this.inner.run(limited, signal)
  }
}
