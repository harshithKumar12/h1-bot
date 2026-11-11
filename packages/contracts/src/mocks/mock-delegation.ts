import type {
  ApprovalPort,
  DelegatedChild,
  DelegationPort,
  DelegationSpec,
  DelegationWaitOutcome,
} from '../index.js'

export interface InMemoryDelegationOptions {
  readonly approvals?: ApprovalPort
  readonly now?: () => number
  /** How a child task ends; tests override it. */
  readonly outcomeOf?: (taskId: string) => DelegationWaitOutcome
}

/** Contract mock (HX13): spawns children with narrowed tools and policy. */
export class InMemoryDelegation implements DelegationPort {
  private readonly now: () => number
  private readonly approvalPort: ApprovalPort | undefined
  private readonly outcomeOf: (taskId: string) => DelegationWaitOutcome
  private readonly byParent = new Map<string, DelegatedChild[]>()
  private sequence = 0

  constructor(options: InMemoryDelegationOptions = {}) {
    this.now = options.now ?? Date.now
    this.approvalPort = options.approvals
    this.outcomeOf = options.outcomeOf ?? (() => 'done')
  }

  async spawn(spec: DelegationSpec): Promise<DelegatedChild> {
    const child: DelegatedChild = Object.freeze({
      taskId: `tchild_${(this.sequence += 1)}`,
      parentTaskId: spec.parentTaskId,
      botId: spec.botId,
      allowedTools: [...spec.allowedTools],
      maxRiskTier: spec.maxRiskTier,
      approvalOwner: spec.approvalOwner ?? 'parent-human',
      createdAt: this.now(),
    })
    const list = this.byParent.get(spec.parentTaskId) ?? []
    list.push(child)
    this.byParent.set(spec.parentTaskId, list)
    return child
  }

  async children(parentTaskId: string): Promise<readonly DelegatedChild[]> {
    return this.byParent.get(parentTaskId) ?? []
  }

  async wait(childTaskId: string): Promise<DelegationWaitOutcome> {
    return this.outcomeOf(childTaskId)
  }

  async approvals(childTaskId: string) {
    if (!this.approvalPort) return []
    return this.approvalPort.list({ taskId: childTaskId })
  }
}

