import { makeEvent, type EventDraft, type EventEnvelope } from '../events/envelope.js'
import type {
  HarnessPort,
  HarnessRun,
  HarnessStartOptions,
  ToolCallRequest,
  ToolCallResult,
} from '../ports/harness.js'

interface RunState {
  running: boolean
  taskId: string
  botId: string
  events: EventEnvelope[]
  seq: number
}

/** In-memory HarnessPort double for parallel development. */
export class InMemoryHarness implements HarnessPort {
  private readonly runs = new Map<string, RunState>()
  private counter = 0

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.counter += 1
    const runId = `run_${this.counter}`
    this.runs.set(runId, {
      running: true,
      taskId: options.taskId,
      botId: options.botId,
      events: [],
      seq: 0,
    })
    return { runId }
  }

  /** Queue a scripted event for a run (test/feature helper). */
  queue(runId: string, draft: Pick<EventDraft, 'type' | 'payload'> & { ts?: number }): EventEnvelope {
    const run = this.require(runId)
    run.seq += 1
    const event = makeEvent(
      {
        taskId: run.taskId,
        botId: run.botId,
        type: draft.type,
        payload: draft.payload,
        ...(draft.ts === undefined ? {} : { ts: draft.ts }),
      },
      run.seq,
    )
    run.events.push(event)
    return event
  }

  async stream(
    runId: string,
    handler: (event: EventEnvelope) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const run = this.require(runId)
    for (const event of run.events) {
      if (signal?.aborted) return
      handler(event)
    }
    run.running = false
  }

  async callTool(request: ToolCallRequest): Promise<ToolCallResult> {
    this.require(request.runId)
    return { ok: true, output: { tool: request.call.name, input: request.call.input } }
  }

  async stop(runId: string): Promise<void> {
    const run = this.runs.get(runId)
    if (run) run.running = false
  }

  isRunning(runId: string): boolean {
    return this.runs.get(runId)?.running ?? false
  }

  private require(runId: string): RunState {
    const run = this.runs.get(runId)
    if (!run) throw new Error(`unknown run: ${runId}`)
    return run
  }
}
