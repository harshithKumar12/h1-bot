import { randomUUID } from 'node:crypto'
import type {
  ApprovalId,
  ApprovalOutcome,
  ApprovalResult,
  BotId,
  PermissionContext,
  TaskId,
  ToolCall,
} from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import { Redactor } from '../redaction/redactor.js'
import { fingerprintValue } from '../util/canonical.js'
import {
  hostPlatform,
  isCaseInsensitivePlatform,
  normalizeWorkspaceRoot,
} from '../workspace/paths.js'

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired'
export type ApprovalDecider = 'human' | 'auto' | 'timeout'
export type AlwaysApproveScope = 'task' | 'bot'

/**
 * One approval. `toolInput` is the redacted copy humans may see; the raw input
 * only exists in memory long enough to compute `fingerprint`.
 */
export interface ApprovalRecord {
  readonly id: ApprovalId
  readonly taskId: TaskId
  readonly botId: BotId
  readonly tool: string
  readonly toolInput: unknown
  readonly workspaceDir: string
  readonly reason: string
  readonly fingerprint: string
  readonly mandatory: boolean
  readonly createdAt: number
  readonly expiresAt: number
  readonly status: ApprovalStatus
  readonly decidedAt?: number
  readonly decidedBy?: ApprovalDecider
  readonly consumedAt?: number
  readonly alwaysApproveId?: string
}

/**
 * A remembered approval. It matches one exact tool call (name + hashed input)
 * for one bot, or for one task of that bot. It has a use cap and an expiry so
 * "always" never means forever.
 */
export interface AlwaysApproveFlag {
  readonly id: string
  readonly botId: BotId
  readonly taskId?: TaskId
  readonly tool: string
  readonly fingerprint: string
  readonly workspaceDir: string
  readonly scope: AlwaysApproveScope
  readonly createdAt: number
  readonly expiresAt: number
  readonly maxUses: number
  readonly uses: number
  readonly createdFrom: ApprovalId
}

/** Persistence seam for S4's SQLite `approvals` table. In-memory by default. */
export interface ApprovalStore {
  saveApproval(record: ApprovalRecord): void
  getApproval(id: ApprovalId): ApprovalRecord | undefined
  listApprovals(): readonly ApprovalRecord[]
  saveFlag(flag: AlwaysApproveFlag): void
  getFlag(id: string): AlwaysApproveFlag | undefined
  listFlags(): readonly AlwaysApproveFlag[]
  deleteFlag(id: string): void
}

export class InMemoryApprovalStore implements ApprovalStore {
  private readonly approvals = new Map<ApprovalId, ApprovalRecord>()
  private readonly flags = new Map<string, AlwaysApproveFlag>()

  saveApproval(record: ApprovalRecord): void {
    this.approvals.set(record.id, record)
  }

  getApproval(id: ApprovalId): ApprovalRecord | undefined {
    return this.approvals.get(id)
  }

  listApprovals(): readonly ApprovalRecord[] {
    return [...this.approvals.values()]
  }

  saveFlag(flag: AlwaysApproveFlag): void {
    this.flags.set(flag.id, flag)
  }

  getFlag(id: string): AlwaysApproveFlag | undefined {
    return this.flags.get(id)
  }

  listFlags(): readonly AlwaysApproveFlag[] {
    return [...this.flags.values()]
  }

  deleteFlag(id: string): void {
    this.flags.delete(id)
  }
}

interface Deferred {
  readonly promise: Promise<ApprovalResult>
  readonly resolve: (result: ApprovalResult) => void
  timer?: ReturnType<typeof setTimeout>
}

export interface ApprovalGateOptions {
  readonly store?: ApprovalStore
  readonly redactor?: Redactor
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
  readonly platform?: string
  /** How long a human has to answer before the request expires. */
  readonly defaultTimeoutMs?: number
  readonly maxTimeoutMs?: number
  /** How long an approved-but-unused decision stays valid. */
  readonly grantTtlMs?: number
  /** Lifetime and use cap of a remembered approval. */
  readonly rememberTtlMs?: number
  readonly rememberMaxUses?: number
  readonly onChange?: (record: ApprovalRecord) => void
}

export interface ApprovalRequestOptions {
  /** No blanket approval is possible for this decision. */
  readonly mandatory?: boolean
  readonly timeoutMs?: number
  readonly allowAlwaysApprove?: boolean
}

export interface DecideOptions {
  /** Remember this exact action for the rest of the task or for the whole bot. */
  readonly remember?: AlwaysApproveScope
}

function toResult(record: ApprovalRecord, fallbackAt: number): ApprovalResult {
  return {
    requestId: record.id,
    outcome: record.status === 'approved' ? 'approved' : 'rejected',
    decidedAt: record.decidedAt ?? fallbackAt,
  }
}

function assertContext(context: PermissionContext): void {
  if (
    typeof context !== 'object' ||
    context === null ||
    typeof context.botId !== 'string' ||
    context.botId.length === 0 ||
    typeof context.taskId !== 'string' ||
    context.taskId.length === 0 ||
    typeof context.workspaceDir !== 'string' ||
    context.workspaceDir.length === 0
  ) {
    throw new SafetyError('invalid_permission_context', 'The approval request is missing a bot, task or workspace.')
  }
}

function assertCall(call: ToolCall): void {
  if (typeof call !== 'object' || call === null || typeof call.name !== 'string' || call.name.length === 0) {
    throw new SafetyError('invalid_tool_input', 'The approval request has no tool name.')
  }
}

export function fingerprintToolCall(call: ToolCall): string {
  return fingerprintValue({ tool: call.name, input: call.input })
}

function sameWorkspace(a: string, b: string, platform: string): boolean {
  try {
    const left = normalizeWorkspaceRoot(a, { platform, allowFilesystemRoot: true })
    const right = normalizeWorkspaceRoot(b, { platform, allowFilesystemRoot: true })
    return isCaseInsensitivePlatform(platform)
      ? left.toLowerCase() === right.toLowerCase()
      : left === right
  } catch {
    return false
  }
}

/**
 * Human-approval gate (checklist P1/P4). `request` blocks until a person
 * decides or the request expires; `create`/`decide` let the UI list and answer
 * requests without a blocking call. Approvals are single-use: `consume` proves
 * the exact call was approved and refuses replays.
 */
export class ApprovalGate {
  private readonly store: ApprovalStore
  private readonly redactor: Redactor
  private readonly now: () => number
  private readonly platform: string
  private readonly idFactory: (prefix: string) => string
  private readonly defaultTimeoutMs: number
  private readonly maxTimeoutMs: number
  private readonly grantTtlMs: number
  private readonly rememberTtlMs: number
  private readonly rememberMaxUses: number
  private readonly onChange?: (record: ApprovalRecord) => void
  private readonly deferred = new Map<ApprovalId, Deferred>()

  constructor(options: ApprovalGateOptions = {}) {
    this.store = options.store ?? new InMemoryApprovalStore()
    this.redactor = options.redactor ?? new Redactor()
    this.now = options.now ?? (() => Date.now())
    this.platform = hostPlatform(options.platform)
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30 * 60_000
    this.maxTimeoutMs = options.maxTimeoutMs ?? 24 * 60 * 60_000
    this.grantTtlMs = options.grantTtlMs ?? 5 * 60_000
    this.rememberTtlMs = options.rememberTtlMs ?? 8 * 60 * 60_000
    this.rememberMaxUses = options.rememberMaxUses ?? 10
    this.onChange = options.onChange
  }

  get records(): ApprovalStore {
    return this.store
  }

  /** Create the request (and auto-approve it if a remembered flag matches). */
  create(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
    options: ApprovalRequestOptions = {},
  ): ApprovalRecord {
    assertContext(context)
    assertCall(call)
    const now = this.now()
    const mandatory = options.mandatory === true
    const fingerprint = fingerprintToolCall(call)
    const timeout = Math.min(
      Math.max(options.timeoutMs ?? this.defaultTimeoutMs, 1),
      this.maxTimeoutMs,
    )

    if (!mandatory && options.allowAlwaysApprove !== false) {
      const flag = this.findFlag(context, call, fingerprint, now)
      if (flag) {
        const record = this.buildRecord({
          context,
          call,
          reason,
          fingerprint,
          mandatory,
          createdAt: now,
          expiresAt: now + this.grantTtlMs,
          status: 'approved',
          decidedAt: now,
          decidedBy: 'auto',
          alwaysApproveId: flag.id,
        })
        this.store.saveFlag({ ...flag, uses: flag.uses + 1 })
        this.store.saveApproval(record)
        this.emit(record)
        return record
      }
    }

    const record = this.buildRecord({
      context,
      call,
      reason,
      fingerprint,
      mandatory,
      createdAt: now,
      expiresAt: now + timeout,
      status: 'pending',
    })
    this.store.saveApproval(record)
    this.ensureDeferred(record)
    this.emit(record)
    return record
  }

  async request(
    context: PermissionContext,
    call: ToolCall,
    reason: string,
    options: ApprovalRequestOptions = {},
  ): Promise<ApprovalResult> {
    const record = this.create(context, call, reason, options)
    if (record.status !== 'pending') return toResult(record, this.now())
    return this.wait(record.id)
  }

  /** Resolve when the request is decided or expires. */
  wait(id: ApprovalId): Promise<ApprovalResult> {
    const existing = this.deferred.get(id)
    if (existing) return existing.promise
    const record = this.store.getApproval(id)
    if (!record) {
      return Promise.reject(new SafetyError('approval_not_found', 'That approval request does not exist.'))
    }
    if (record.status !== 'pending') return Promise.resolve(toResult(record, this.now()))
    return this.ensureDeferred(record).promise
  }

  decide(id: ApprovalId, outcome: ApprovalOutcome, options: DecideOptions = {}): ApprovalRecord {
    const record = this.store.getApproval(id)
    if (!record) {
      throw new SafetyError('approval_not_found', 'That approval request does not exist.')
    }
    if (record.status !== 'pending') {
      throw new SafetyError('approval_not_pending', 'That approval request was already decided.')
    }
    const now = this.now()
    if (record.expiresAt <= now) {
      const expired = this.finishPending(record, 'expired', 'timeout', now)
      throw new SafetyError('approval_expired', 'That approval request expired before it was answered.', {
        requestId: expired.id,
      })
    }
    if (options.remember !== undefined && outcome !== 'approved') {
      throw new SafetyError('approval_not_permitted', 'A rejection cannot be remembered as an approval.')
    }
    if (options.remember !== undefined && record.mandatory) {
      throw new SafetyError(
        'approval_not_permitted',
        'This action always needs approval; it cannot be remembered.',
      )
    }

    let flag: AlwaysApproveFlag | undefined
    if (options.remember !== undefined) {
      flag = {
        id: this.idFactory('apf'),
        botId: record.botId,
        ...(options.remember === 'task' ? { taskId: record.taskId } : {}),
        tool: record.tool,
        fingerprint: record.fingerprint,
        workspaceDir: record.workspaceDir,
        scope: options.remember,
        createdAt: now,
        expiresAt: now + this.rememberTtlMs,
        maxUses: this.rememberMaxUses,
        uses: 0,
        createdFrom: record.id,
      }
      this.store.saveFlag(flag)
    }

    const updated: ApprovalRecord = Object.freeze({
      ...record,
      status: outcome,
      decidedAt: now,
      decidedBy: 'human',
      expiresAt: outcome === 'approved' ? now + this.grantTtlMs : record.expiresAt,
      ...(flag ? { alwaysApproveId: flag.id } : {}),
    })
    this.store.saveApproval(updated)
    this.emit(updated)
    this.resolve(updated)
    return updated
  }

  /**
   * Prove this exact call was approved and mark the approval used. Any replay,
   * different input, different task/bot/workspace or stale decision is refused.
   */
  consume(id: ApprovalId, context: PermissionContext, call: ToolCall): ApprovalRecord {
    assertContext(context)
    assertCall(call)
    const record = this.store.getApproval(id)
    if (!record) {
      throw new SafetyError('approval_not_found', 'That approval request does not exist.')
    }
    if (record.status === 'expired') {
      throw new SafetyError('approval_expired', 'That approval expired.')
    }
    if (record.status !== 'approved') {
      throw new SafetyError('approval_rejected', 'That action was not approved.')
    }
    if (record.consumedAt !== undefined) {
      throw new SafetyError('approval_replayed', 'That approval was already used once.')
    }
    const now = this.now()
    if (record.expiresAt <= now) {
      const expired: ApprovalRecord = Object.freeze({ ...record, status: 'expired' })
      this.store.saveApproval(expired)
      throw new SafetyError('approval_expired', 'That approval expired before it was used.')
    }
    if (
      record.taskId !== context.taskId ||
      record.botId !== context.botId ||
      !sameWorkspace(record.workspaceDir, context.workspaceDir, this.platform) ||
      record.tool !== call.name ||
      record.fingerprint !== fingerprintToolCall(call)
    ) {
      throw new SafetyError(
        'approval_fingerprint_mismatch',
        'That approval was for a different action, task or workspace.',
      )
    }
    const consumed: ApprovalRecord = Object.freeze({ ...record, consumedAt: now })
    this.store.saveApproval(consumed)
    this.emit(consumed)
    return consumed
  }

  get(id: ApprovalId): ApprovalRecord | undefined {
    return this.store.getApproval(id)
  }

  list(): readonly ApprovalRecord[] {
    return this.store.listApprovals()
  }

  listPending(filter: { taskId?: TaskId; botId?: BotId } = {}): readonly ApprovalRecord[] {
    return this.store
      .listApprovals()
      .filter(
        (record) =>
          record.status === 'pending' &&
          (filter.taskId === undefined || record.taskId === filter.taskId) &&
          (filter.botId === undefined || record.botId === filter.botId),
      )
      .toSorted((a, b) => a.createdAt - b.createdAt)
  }

  listFlags(): readonly AlwaysApproveFlag[] {
    return this.store.listFlags()
  }

  revokeFlag(id: string): boolean {
    if (!this.store.getFlag(id)) return false
    this.store.deleteFlag(id)
    return true
  }

  /** Reject everything still pending (used on shutdown / workspace removal). */
  close(): void {
    const now = this.now()
    for (const record of this.store.listApprovals()) {
      if (record.status === 'pending') this.finishPending(record, 'expired', 'timeout', now)
    }
  }

  private findFlag(
    context: PermissionContext,
    call: ToolCall,
    fingerprint: string,
    now: number,
  ): AlwaysApproveFlag | undefined {
    const candidates = this.store
      .listFlags()
      .filter(
        (flag) =>
          flag.botId === context.botId &&
          flag.tool === call.name &&
          flag.fingerprint === fingerprint &&
          flag.expiresAt > now &&
          flag.uses < flag.maxUses &&
          sameWorkspace(flag.workspaceDir, context.workspaceDir, this.platform) &&
          (flag.scope === 'bot' || flag.taskId === context.taskId),
      )
      .toSorted((a, b) => {
        if (a.scope !== b.scope) return a.scope === 'task' ? -1 : 1
        return b.createdAt - a.createdAt
      })
    return candidates[0]
  }

  private buildRecord(input: {
    context: PermissionContext
    call: ToolCall
    reason: string
    fingerprint: string
    mandatory: boolean
    createdAt: number
    expiresAt: number
    status: ApprovalStatus
    decidedAt?: number
    decidedBy?: ApprovalDecider
    alwaysApproveId?: string
  }): ApprovalRecord {
    return Object.freeze({
      id: this.idFactory('apr'),
      taskId: input.context.taskId,
      botId: input.context.botId,
      tool: input.call.name,
      toolInput: this.redactor.redact(input.call.input),
      workspaceDir: input.context.workspaceDir,
      reason: this.redactor.redactText(input.reason),
      fingerprint: input.fingerprint,
      mandatory: input.mandatory,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      status: input.status,
      ...(input.decidedAt !== undefined ? { decidedAt: input.decidedAt } : {}),
      ...(input.decidedBy !== undefined ? { decidedBy: input.decidedBy } : {}),
      ...(input.alwaysApproveId !== undefined ? { alwaysApproveId: input.alwaysApproveId } : {}),
    })
  }

  private ensureDeferred(record: ApprovalRecord): Deferred {
    const existing = this.deferred.get(record.id)
    if (existing) return existing
    // The executor runs synchronously, so `resolve` is always assigned before
    // the promise can be awaited.
    let resolve!: (result: ApprovalResult) => void
    const promise = new Promise<ApprovalResult>((res) => {
      resolve = res
    })
    const deferred: Deferred = { promise, resolve }
    this.deferred.set(record.id, deferred)
    const delay = Math.max(record.expiresAt - this.now(), 0)
    const timer = setTimeout(() => {
      const current = this.store.getApproval(record.id)
      if (current && current.status === 'pending') {
        this.finishPending(current, 'expired', 'timeout', this.now())
      }
    }, delay)
    ;(timer as { unref?: () => void }).unref?.()
    deferred.timer = timer
    return deferred
  }

  private finishPending(
    record: ApprovalRecord,
    status: ApprovalStatus,
    decidedBy: ApprovalDecider,
    now: number,
  ): ApprovalRecord {
    const updated: ApprovalRecord = Object.freeze({
      ...record,
      status,
      decidedAt: now,
      decidedBy,
    })
    this.store.saveApproval(updated)
    this.emit(updated)
    this.resolve(updated)
    return updated
  }

  private resolve(record: ApprovalRecord): void {
    const deferred = this.deferred.get(record.id)
    if (!deferred) return
    if (deferred.timer !== undefined) clearTimeout(deferred.timer)
    this.deferred.delete(record.id)
    deferred.resolve(toResult(record, this.now()))
  }

  private emit(record: ApprovalRecord): void {
    if (!this.onChange) return
    try {
      this.onChange(record)
    } catch {
      // A UI listener must never break the gate.
    }
  }
}
