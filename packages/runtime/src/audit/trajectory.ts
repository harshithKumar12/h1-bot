import type {
  ApprovalAuditRecord,
  AuditRecord,
  ModelCallAuditRecord,
  StateChangeAuditRecord,
  ToolCallAuditRecord,
} from './audit-log.js'

/**
 * A run reconstructed from its audit records (HX11).
 *
 * The output is a pure function of the records and is deterministic: records
 * are ordered by `seq` before anything else happens, and each model call opens
 * a step. Tool calls, approvals and state changes are attached to the step that
 * was open when they happened. Records that precede the first model call (for
 * example the queued -> running transition) form a leading step whose
 * `modelCall` is `null`, so no audit row is silently dropped.
 */
export interface ModelCallEntry {
  readonly seq: number
  readonly ts: number
  readonly runId?: string
  readonly prompt: string
  readonly response: string
  readonly tokensIn: number
  readonly tokensOut: number
  readonly model: string
  readonly durationMs: number
}

export interface ToolCallEntry {
  readonly seq: number
  readonly ts: number
  readonly runId?: string
  readonly tool: string
  readonly args: unknown
  readonly result: unknown
  readonly durationMs: number
  readonly ok: boolean
}

export interface ApprovalEntry {
  readonly seq: number
  readonly ts: number
  readonly runId?: string
  readonly requestId: string
  readonly tier: string
  readonly decision: string
  readonly decidedBy: string
}

export interface StateChangeEntry {
  readonly seq: number
  readonly ts: number
  readonly runId?: string
  readonly from: string
  readonly to: string
  readonly reason?: string
}

export interface TrajectoryStep {
  readonly index: number
  /** `null` only for records that arrived before the first model call. */
  readonly modelCall: ModelCallEntry | null
  readonly toolCalls: readonly ToolCallEntry[]
  readonly approvals: readonly ApprovalEntry[]
  readonly stateChanges: readonly StateChangeEntry[]
}

export interface TrajectoryTotals {
  readonly steps: number
  readonly modelCalls: number
  readonly toolCalls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly tokensTotal: number
  readonly modelDurationMs: number
  readonly toolDurationMs: number
  readonly approvalsAsked: number
  readonly approvalsApproved: number
  readonly approvalsRejected: number
}

export interface Trajectory {
  readonly taskId: string | null
  readonly runId: string | null
  readonly steps: readonly TrajectoryStep[]
  readonly totals: TrajectoryTotals
}

interface StepDraft {
  modelCall: ModelCallEntry | null
  readonly toolCalls: ToolCallEntry[]
  readonly approvals: ApprovalEntry[]
  readonly stateChanges: StateChangeEntry[]
}

function runIdOf(record: AuditRecord): { runId?: string } {
  return record.runId === undefined ? {} : { runId: record.runId }
}

function toModelCall(record: ModelCallAuditRecord): ModelCallEntry {
  return {
    seq: record.seq,
    ts: record.ts,
    ...runIdOf(record),
    prompt: record.payload.prompt,
    response: record.payload.response,
    tokensIn: record.payload.tokensIn,
    tokensOut: record.payload.tokensOut,
    model: record.payload.model,
    durationMs: record.payload.durationMs,
  }
}

function toToolCall(record: ToolCallAuditRecord): ToolCallEntry {
  return {
    seq: record.seq,
    ts: record.ts,
    ...runIdOf(record),
    tool: record.payload.tool,
    args: record.payload.args,
    result: record.payload.result,
    durationMs: record.payload.durationMs,
    ok: record.payload.ok,
  }
}

function toApproval(record: ApprovalAuditRecord): ApprovalEntry {
  return {
    seq: record.seq,
    ts: record.ts,
    ...runIdOf(record),
    requestId: record.payload.requestId,
    tier: record.payload.tier,
    decision: record.payload.decision,
    decidedBy: record.payload.decidedBy,
  }
}

function toStateChange(record: StateChangeAuditRecord): StateChangeEntry {
  return {
    seq: record.seq,
    ts: record.ts,
    ...runIdOf(record),
    from: record.payload.from,
    to: record.payload.to,
    ...(record.payload.reason === undefined ? {} : { reason: record.payload.reason }),
  }
}

/** Rebuild the ordered trajectory of a run from its audit records. */
export function buildTrajectory(records: readonly AuditRecord[]): Trajectory {
  // ES2022 lib (tsconfig.base) has no Array#toSorted.
  // oxlint-disable-next-line unicorn/no-array-sort
  const ordered = [...records].sort((left, right) => left.seq - right.seq)
  const drafts: StepDraft[] = []
  let current: StepDraft | null = null

  for (const record of ordered) {
    if (record.type === 'model_call') {
      current = { modelCall: toModelCall(record), toolCalls: [], approvals: [], stateChanges: [] }
      drafts.push(current)
      continue
    }
    if (!current) {
      current = { modelCall: null, toolCalls: [], approvals: [], stateChanges: [] }
      drafts.push(current)
    }
    switch (record.type) {
      case 'tool_call':
        current.toolCalls.push(toToolCall(record))
        break
      case 'approval':
        current.approvals.push(toApproval(record))
        break
      case 'state_change':
        current.stateChanges.push(toStateChange(record))
        break
    }
  }

  let modelCalls = 0
  let toolCalls = 0
  let tokensIn = 0
  let tokensOut = 0
  let modelDurationMs = 0
  let toolDurationMs = 0
  let approvalsAsked = 0
  let approvalsApproved = 0
  let approvalsRejected = 0

  for (const record of ordered) {
    switch (record.type) {
      case 'model_call':
        modelCalls += 1
        tokensIn += record.payload.tokensIn
        tokensOut += record.payload.tokensOut
        modelDurationMs += record.payload.durationMs
        break
      case 'tool_call':
        toolCalls += 1
        toolDurationMs += record.payload.durationMs
        break
      case 'approval':
        approvalsAsked += 1
        if (record.payload.decision === 'approved') approvalsApproved += 1
        if (record.payload.decision === 'rejected') approvalsRejected += 1
        break
      case 'state_change':
        break
    }
  }

  const steps = drafts.map((draft, index): TrajectoryStep => ({
    index,
    modelCall: draft.modelCall,
    toolCalls: draft.toolCalls,
    approvals: draft.approvals,
    stateChanges: draft.stateChanges,
  }))

  const first = ordered[0]
  return {
    taskId: first?.taskId ?? null,
    runId: ordered.find((record) => record.runId !== undefined)?.runId ?? null,
    steps,
    totals: {
      steps: steps.length,
      modelCalls,
      toolCalls,
      tokensIn,
      tokensOut,
      tokensTotal: tokensIn + tokensOut,
      modelDurationMs,
      toolDurationMs,
      approvalsAsked,
      approvalsApproved,
      approvalsRejected,
    },
  }
}
