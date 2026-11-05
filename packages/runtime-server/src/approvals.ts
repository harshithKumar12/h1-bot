import type { ApprovalId, ApprovalOutcome } from '@h1bot/contracts'
import type { DurableRuntime } from '@h1bot/runtime'
import { ApprovalGate, type ApprovalRecord as GateApprovalRecord } from '@h1bot/safety'

/**
 * Human approvals requested by the harness (P1/P4) surfaced as durable runtime
 * events.
 *
 * The safety `ApprovalGate` blocks the tool call until a person decides. This
 * broker mirrors every pending/decided approval into the runtime event log and
 * keeps the task state honest (`waiting_approval` while a decision is pending),
 * so the UI can show it, the event history records it and a restart can report
 * it. The gate remains the single source of truth; the broker never approves
 * anything by itself.
 */
export interface ApprovalView {
  readonly id: string
  readonly taskId: string
  readonly requestId: string
  readonly botId: string
  readonly toolCall: { readonly name: string; readonly input: unknown }
  readonly workspaceDir: string
  readonly reason: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly mandatory: boolean
  readonly outcome?: 'approved' | 'rejected'
  readonly decidedAt?: number
}

export interface ApprovalBrokerOptions {
  readonly timeoutMs?: number
  readonly now?: () => number
}

function toView(record: GateApprovalRecord): ApprovalView {
  return {
    id: record.id,
    taskId: record.taskId,
    requestId: record.id,
    botId: record.botId,
    toolCall: { name: record.tool, input: record.toolInput },
    workspaceDir: record.workspaceDir,
    reason: record.reason,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    mandatory: record.mandatory,
    ...(record.status === 'approved' || record.status === 'rejected'
      ? { outcome: record.status, decidedAt: record.decidedAt ?? record.createdAt }
      : {}),
  }
}

export class ApprovalBroker {
  readonly gate: ApprovalGate
  private runtime: DurableRuntime | null = null
  private readonly seen = new Map<string, string>()
  private closed = false

  constructor(options: ApprovalBrokerOptions = {}) {
    this.gate = new ApprovalGate({
      now: options.now ?? (() => Date.now()),
      ...(options.timeoutMs === undefined ? {} : { defaultTimeoutMs: options.timeoutMs }),
      onChange: (record) => this.onChange(record),
    })
  }

  /** The runtime is created after the gate (permission -> harness -> runtime). */
  attach(runtime: DurableRuntime): void {
    this.runtime = runtime
  }

  list(filter: { taskId?: string; botId?: string } = {}): ApprovalView[] {
    return this.gate
      .list()
      .filter(
        (record) =>
          (filter.taskId === undefined || record.taskId === filter.taskId) &&
          (filter.botId === undefined || record.botId === filter.botId),
      )
      .map(toView)
  }

  pending(filter: { taskId?: string; botId?: string } = {}): ApprovalView[] {
    return this.gate.listPending(filter).map(toView)
  }

  /** Answer one request. The blocked tool call resumes as soon as this returns. */
  decide(taskId: string, requestId: string, outcome: ApprovalOutcome): ApprovalView {
    const id = requestId as ApprovalId
    const record = this.gate.get(id)
    if (record === undefined || record.taskId !== taskId) {
      throw new Error('approval_not_found')
    }
    const updated = this.gate.decide(id, outcome)
    return toView(updated)
  }

  /** Reject everything still waiting for one task (cancel/shutdown). */
  rejectPending(taskId: string): number {
    let rejected = 0
    for (const record of this.gate.listPending({ taskId })) {
      try {
        this.gate.decide(record.id, 'rejected')
        rejected += 1
      } catch {
        // Already decided or expired between the listing and the decision.
      }
    }
    return rejected
  }

  close(): void {
    this.closed = true
    this.gate.close()
  }

  private onChange(record: GateApprovalRecord): void {
    if (this.closed || this.runtime === null) return
    const outcome =
      record.status === 'pending'
        ? 'pending'
        : record.status === 'approved'
          ? 'approved'
          : record.status === 'rejected'
            ? 'rejected'
            : 'expired'
    const key = `${record.status}:${record.consumedAt === undefined ? '' : 'used'}`
    if (this.seen.get(record.id) === key) return
    this.seen.set(record.id, key)

    try {
      if (outcome === 'pending') {
        this.runtime.publish(record.taskId, 'approval.request', {
          requestId: record.id,
          toolCall: { name: record.tool, input: record.toolInput },
          reason: record.reason,
          expiresAt: record.expiresAt,
        })
      } else {
        this.runtime.publish(record.taskId, 'approval.resolved', {
          requestId: record.id,
          outcome: outcome === 'approved' ? 'approved' : 'rejected',
          ...(outcome === 'expired' ? { reason: 'expired' } : {}),
        })
      }
    } catch {
      // A deleted/missing task must not break the approval gate.
    }

    void this.syncTaskState(record, outcome)
  }

  private async syncTaskState(
    record: GateApprovalRecord,
    outcome: 'pending' | 'approved' | 'rejected' | 'expired',
  ): Promise<void> {
    const runtime = this.runtime
    if (runtime === null) return
    try {
      const task = await runtime.getTask(record.taskId)
      if (task === null) return
      if (outcome === 'pending' && task.state === 'running') {
        await runtime.transition(record.taskId, 'waiting_approval')
      } else if (outcome === 'approved' && task.state === 'waiting_approval') {
        await runtime.transition(record.taskId, 'running')
      } else if (
        (outcome === 'rejected' || outcome === 'expired') &&
        task.state === 'waiting_approval'
      ) {
        await runtime.transition(record.taskId, 'failed')
      }
    } catch {
      // Concurrent cancellation or completion already moved the task.
    }
  }
}
