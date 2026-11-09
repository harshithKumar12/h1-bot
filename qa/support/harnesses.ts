/**
 * Test doubles for the harness seam. They are deterministic but otherwise real:
 * the runtime drives them through the same `HarnessPort` code the production
 * adapter uses, so permission checks, idempotency and event recording all run.
 */
import { makeEvent, type EventEnvelope, type HarnessPort, type HarnessRun, type HarnessStartOptions, type ToolCall, type ToolCallRequest, type ToolCallResult } from '../../packages/contracts/src/index.js'
import type { StepRunner } from '../../packages/runtime/src/index.js'

export interface HarnessCall {
  readonly runId: string
  readonly call: ToolCall
  readonly idempotencyKey?: string
}

export interface ScriptedHarnessOptions {
  /** Return a custom result (and, if desired, a secret-bearing output). */
  readonly onCall?: (request: ToolCallRequest) => ToolCallResult | Promise<ToolCallResult>
  /** Emit an agent.message with this text before finishing the stream. */
  readonly message?: string
  /** Delay between the two streamed messages, so a kill can land mid-run. */
  readonly streamDelayMs?: number
}

/** Records every tool call the runtime asks it to execute. */
export class ScriptedHarness implements HarnessPort {
  readonly calls: HarnessCall[] = []
  readonly started: HarnessStartOptions[] = []
  private counter = 0
  private readonly running = new Set<string>()
  private readonly options: ScriptedHarnessOptions

  constructor(options: ScriptedHarnessOptions = {}) {
    this.options = options
  }

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.counter += 1
    const runId = `run_qa_${this.counter}`
    this.running.add(runId)
    this.started.push(options)
    return { runId }
  }

  async stream(
    runId: string,
    handler: (event: EventEnvelope) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const started = this.started.at(-1)
    if (started === undefined) return
    handler(
      makeEvent(
        {
          taskId: started.taskId,
          botId: started.botId,
          type: 'agent.message',
          payload: { text: this.options.message ?? `Working on: ${started.goal}` },
        },
        1,
      ),
    )
    await new Promise<void>((resolve) =>
      setTimeout(resolve, this.options.streamDelayMs ?? 5),
    )
    if (signal?.aborted) return
    this.running.delete(runId)
  }

  async callTool(request: ToolCallRequest): Promise<ToolCallResult> {
    this.calls.push({
      runId: request.runId,
      call: request.call,
      ...(request.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: request.idempotencyKey }),
    })
    if (this.options.onCall) return this.options.onCall(request)
    return { ok: true }
  }

  async stop(runId: string): Promise<void> {
    this.running.delete(runId)
  }

  isRunning(runId: string): boolean {
    return this.running.has(runId)
  }
}

export interface ToolStepOptions {
  /** Extra idempotency key; the runtime still scopes it to the task and todo. */
  readonly idempotencyKey?: string
  /** Feed a harness event into the durable log before the tool call. */
  readonly forward?: { readonly type: string; readonly payload: unknown }
  /** Throw after the tool call, to exercise the error/redaction path. */
  readonly throwAfter?: Error
}

/**
 * A step runner that starts one harness run and performs exactly one tool call.
 * The runtime's `invokeTool` therefore applies the real permission policy,
 * durable approvals and the idempotency ledger.
 */
export function toolStepRunner(
  harness: HarnessPort,
  call: ToolCall,
  options: ToolStepOptions = {},
): StepRunner {
  return {
    async run(context) {
      const run = await harness.start({
        taskId: context.task.id,
        botId: context.task.botId,
        goal: context.todo.title,
        workspaceDir: context.task.workspaceDir,
        model: context.task.model,
        permissionLevel: context.task.permissionLevel,
      })
      context.useRun(run.runId)
      if (options.forward !== undefined) {
        context.forward(options.forward)
      }
      await context.callTool(
        call,
        options.idempotencyKey === undefined
          ? undefined
          : { idempotencyKey: options.idempotencyKey },
      )
      if (options.throwAfter !== undefined) throw options.throwAfter
      return {}
    },
  }
}

/** A runner that only forwards an event and completes (no tool call). */
export function forwardStepRunner(
  forwarded: { readonly type: string; readonly payload: unknown },
): StepRunner {
  return {
    async run(context) {
      context.forward(forwarded)
      return {}
    },
  }
}
