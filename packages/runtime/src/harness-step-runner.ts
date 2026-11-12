import type { HarnessPort } from '@h1bot/contracts'
import type { StepContext, StepOutcome, StepRunner } from './types.js'

/**
 * Default step runner: one harness run per todo item. Streams harness events
 * into the durable event log and stops the run cooperatively on abort.
 */
export class HarnessStepRunner implements StepRunner {
  private readonly harness: HarnessPort

  constructor(harness: HarnessPort) {
    this.harness = harness
  }

  async run(context: StepContext, signal: AbortSignal): Promise<StepOutcome> {
    const run = await this.harness.start({
      taskId: context.task.id,
      botId: context.task.botId,
      goal: context.todo.title,
      workspaceDir: context.workspaceDir ?? context.task.workspaceDir,
      model: context.task.model,
      permissionLevel: context.task.permissionLevel,
      ...(context.instructions === undefined ? {} : { instructions: context.instructions }),
    })

    try {
      context.useRun(run.runId)
      await this.harness.stream(
        run.runId,
        (event) => {
          context.forward({ type: event.type, payload: event.payload, ts: event.ts })
        },
        signal,
      )
      if (signal.aborted) return { result: { runId: run.runId, aborted: true } }
      return { result: { runId: run.runId } }
    } finally {
      await this.harness.stop(run.runId)
    }
  }
}
