import type {
  ApprovalCreateInput,
  ApprovalDecision,
  ApprovalFilter,
  ApprovalPort,
  ApprovalRequestRecord,
  ScopedApprovalToken,
} from '../index.js'

export interface InMemoryApprovalOptions {
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
  /** Mints the scoped token on approval; the real runtime signs an HMAC. */
  readonly mintToken?: (request: ApprovalRequestRecord, decidedBy: string, at: number) => ScopedApprovalToken
}

const DEFAULT_TOKEN_TTL_MS = 10 * 60_000

function defaultToken(request: ApprovalRequestRecord, decidedBy: string, at: number): ScopedApprovalToken {
  return {
    runId: request.runId ?? 'run_mock',
    stepId: request.stepId ?? 'step_mock',
    tool: request.tool,
    argsHash: request.argsHash,
    expiresAt: at + DEFAULT_TOKEN_TTL_MS,
    approver: decidedBy,
    signature: 'mock-signature',
  }
}

/** Contract mock (HX2/HX4/HX7): durable records, no waiting, no promises. */
export class InMemoryApproval implements ApprovalPort {
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string
  private readonly mintToken: (request: ApprovalRequestRecord, decidedBy: string, at: number) => ScopedApprovalToken
  private readonly requests = new Map<string, ApprovalRequestRecord>()
  private readonly byKey = new Map<string, string>()
  private sequence = 0

  constructor(options: InMemoryApprovalOptions = {}) {
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${(this.sequence += 1)}`)
    this.mintToken = options.mintToken ?? defaultToken
  }

  async create(input: ApprovalCreateInput): Promise<ApprovalRequestRecord> {
    const existing = this.byKey.get(input.idempotencyKey)
    if (existing) return this.requests.get(existing) as ApprovalRequestRecord
    const request: ApprovalRequestRecord = Object.freeze({
      id: this.idFactory('apr'),
      taskId: input.taskId,
      botId: input.botId,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.stepId === undefined ? {} : { stepId: input.stepId }),
      ...(input.todoId === undefined ? {} : { todoId: input.todoId }),
      tool: input.tool,
      args: input.args,
      argsHash: input.argsHash,
      tier: input.tier,
      riskSummary: input.riskSummary,
      proposedOutcome: input.proposedOutcome,
      reason: input.reason,
      status: 'pending',
      mandatory: input.mandatory,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      escalationLevel: 0,
      idempotencyKey: input.idempotencyKey,
      ...(input.bundleId === undefined ? {} : { bundleId: input.bundleId }),
    })
    this.requests.set(request.id, request)
    this.byKey.set(input.idempotencyKey, request.id)
    return request
  }

  async resolve(
    requestId: string,
    outcome: 'approved' | 'rejected',
    decidedBy: string,
    reason?: string,
  ): Promise<ApprovalDecision> {
    const current = this.require(requestId)
    if (current.status !== 'pending' && current.status !== 'escalated') {
      if (current.status === 'approved' || current.status === 'rejected') {
        return {
          requestId,
          outcome: current.status,
          decidedBy: current.decidedBy ?? decidedBy,
          decidedAt: current.decidedAt ?? this.now(),
          ...(reason === undefined ? {} : { reason }),
        }
      }
      throw new Error(`approval_not_pending:${current.status}`)
    }
    const at = this.now()
    const updated: ApprovalRequestRecord = Object.freeze({
      ...current,
      status: outcome,
      decidedAt: at,
      decidedBy,
    })
    this.requests.set(requestId, updated)
    return {
      requestId,
      outcome,
      decidedBy,
      decidedAt: at,
      ...(reason === undefined ? {} : { reason }),
      ...(outcome === 'approved'
        ? { token: this.mintToken(updated, decidedBy, at) }
        : {}),
    }
  }

  async list(filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    return [...this.requests.values()]
      .filter(
        (request) =>
          (filter.taskId === undefined || request.taskId === filter.taskId) &&
          (filter.botId === undefined || request.botId === filter.botId) &&
          (filter.runId === undefined || request.runId === filter.runId) &&
          (filter.status === undefined || request.status === filter.status) &&
          (filter.bundleId === undefined || request.bundleId === filter.bundleId),
      )
      // ES2022 lib has no Array#toSorted; this copy is never mutated later.
      // oxlint-disable-next-line unicorn/no-array-sort
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async get(requestId: string): Promise<ApprovalRequestRecord | null> {
    return this.requests.get(requestId) ?? null
  }

  async expire(now: number, filter: ApprovalFilter = {}): Promise<readonly ApprovalRequestRecord[]> {
    const expired: ApprovalRequestRecord[] = []
    for (const request of await this.list(filter)) {
      if (request.status !== 'pending' && request.status !== 'escalated') continue
      if (request.expiresAt > now) continue
      const updated: ApprovalRequestRecord = Object.freeze({
        ...request,
        status: 'expired',
        decidedAt: now,
        decidedBy: 'timeout',
      })
      this.requests.set(request.id, updated)
      expired.push(updated)
    }
    return expired
  }

  async escalate(requestId: string, reason: string): Promise<ApprovalRequestRecord> {
    const current = this.require(requestId)
    if (current.status !== 'pending' && current.status !== 'escalated') {
      throw new Error(`approval_not_pending:${current.status}`)
    }
    const updated: ApprovalRequestRecord = Object.freeze({
      ...current,
      status: 'escalated',
      escalationLevel: current.escalationLevel + 1,
      escalatedAt: this.now(),
      reason: `${current.reason} (escalated: ${reason})`,
    })
    this.requests.set(requestId, updated)
    return updated
  }

  private require(requestId: string): ApprovalRequestRecord {
    const request = this.requests.get(requestId)
    if (!request) throw new Error('approval_not_found')
    return request
  }
}

