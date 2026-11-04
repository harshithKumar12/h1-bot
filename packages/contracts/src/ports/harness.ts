import type { EventEnvelope } from '../events/envelope.js'
import type { RunId } from '../types/ids.js'
import type { ModelRef } from './model.js'
import type { PermissionLevel, ToolCall } from './permission.js'

/**
 * HarnessPort: the thin seam over the vendored OpenCode core. S5 is the ONLY
 * session that implements this and the only code that imports core internals.
 */
export interface HarnessStartOptions {
  readonly taskId: string
  readonly botId: string
  readonly goal: string
  /** Standing instructions for this bot (G2). */
  readonly instructions?: string
  /** Absolute workspace root the run is bound to. */
  readonly workspaceDir: string
  readonly model: ModelRef
  readonly permissionLevel: PermissionLevel
}

export interface HarnessRun {
  readonly runId: RunId
}

export interface ToolCallRequest {
  readonly runId: RunId
  readonly call: ToolCall
  /** Idempotency key so a replayed call does not double-apply side effects (R8). */
  readonly idempotencyKey?: string
}

export interface ToolCallResult {
  readonly ok: boolean
  readonly output?: unknown
  /** Human-readable error; never contains secrets. */
  readonly error?: string
}

export interface HarnessPort {
  /** Begin a run for a task. Resolves once the run is accepted. */
  start(options: HarnessStartOptions): Promise<HarnessRun>
  /** Stream events until the run ends or `signal` aborts. */
  stream(runId: RunId, handler: (event: EventEnvelope) => void, signal?: AbortSignal): Promise<void>
  /** Execute (or ask the runtime to execute) a tool call for a run. */
  callTool(request: ToolCallRequest): Promise<ToolCallResult>
  /** Cooperative stop; must be idempotent. */
  stop(runId: RunId): Promise<void>
  isRunning(runId: RunId): boolean
}
