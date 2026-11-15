import type { FeatureFlagName } from '@h1bot/contracts'
import {
  DEFAULT_DEDUPE_TTL_MS,
  InMemoryDedupeStore,
  type DedupeStore,
} from './dedupe.js'
import { InMemoryCursorStore, type CursorStore } from './cursors.js'
import { ConnectorError, failureLabel } from './errors.js'
import { connectorLoopEnabled } from './flags.js'
import { NudgeInbox } from './inbox.js'
import { NOOP_NUDGE_NOTIFIER } from './notifier.js'
import { NudgeTierPolicy } from './approvals.js'
import { ConnectorRateLimiter } from './rate-limit.js'
import {
  assertReadOnlyScopes,
  resolveRateLimit,
  type RateLimitPolicy,
} from './scopes.js'
import { NudgeRuleEngine } from './rules.js'
import {
  DEFAULT_QUIET_HOURS,
  isQuietNow,
  mayNotifyDuringQuiet,
  normalizeQuietHours,
  type QuietHoursConfig,
} from './quiet-hours.js'
import type {
  Connector,
  ConnectorItem,
  ConnectorRunReport,
  ConnectorSource,
  Nudge,
  NudgeActResult,
  NudgeApprovals,
  NudgeActionExecutor,
  NudgeDeliveryFailure,
  NudgeDraft,
  NudgeNotifier,
  NudgeRecord,
  NudgeRule,
  NudgeTierPolicyOptions,
  PollConnector,
  PushConnector,
  RuleContext,
} from './types.js'
import { nudgeIdFor } from './util.js'

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1_000
const MAX_ITEMS_PER_POLL = 25
const MAX_WINDOW_ITEMS = 200
const MAX_WINDOW_AGE_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_DELIVERY_FAILURES = 20

export interface ConnectorLoopOptions {
  readonly connectors?: readonly Connector[]
  readonly rules?: readonly NudgeRule[]
  readonly inbox?: NudgeInbox
  readonly dedupe?: DedupeStore
  readonly cursors?: CursorStore
  readonly notifier?: NudgeNotifier
  readonly quietHours?: Partial<QuietHoursConfig>
  readonly tierPolicy?: NudgeTierPolicy | NudgeTierPolicyOptions
  readonly approvals?: NudgeApprovals
  readonly executor?: NudgeActionExecutor
  readonly now?: () => number
  readonly flags?: Partial<Record<FeatureFlagName, boolean>>
  readonly rateLimits?: {
    readonly sources?: Partial<Record<ConnectorSource, Partial<RateLimitPolicy>>>
    readonly connectors?: Readonly<Record<string, Partial<RateLimitPolicy>>>
  }
  readonly maxItemsPerPoll?: number
  readonly window?: { readonly maxItems?: number; readonly maxAgeMs?: number }
  readonly dedupeTtlMs?: number
  readonly approvalTtlMs?: number
}

function windowKey(item: ConnectorItem): string {
  return `${item.source}\u0000${item.externalId}`
}

function emptyReport(
  connector: Pick<Connector, 'id' | 'mode'>,
  skippedReason: ConnectorRunReport['skippedReason'],
  extra: Partial<ConnectorRunReport> = {},
): ConnectorRunReport {
  return {
    connectorId: connector.id,
    mode: connector.mode,
    status: 'skipped',
    fetched: 0,
    nudges: 0,
    duplicates: 0,
    delivered: 0,
    held: 0,
    ...(skippedReason === undefined ? {} : { skippedReason }),
    ...extra,
  }
}

/**
 * The connector-driven loop.
 *
 * One tick asks each poll connector for items, keeps a bounded recent window,
 * runs the rules, dedupes, records a nudge in the inbox and asks the notifier to
 * deliver it outside quiet hours. It never writes through a connector and never
 * performs an action: `act()` needs the tier policy, an approval decision and a
 * host-provided executor.
 */
export class ConnectorLoop {
  private readonly connectors = new Map<string, Connector>()
  private readonly ratePolicies = new Map<string, RateLimitPolicy>()
  private readonly cursors: CursorStore
  private readonly window = new Map<string, ConnectorItem>()
  private readonly ruleEngine: NudgeRuleEngine
  private readonly inboxService: NudgeInbox
  private readonly dedupe: DedupeStore
  private readonly notifier: NudgeNotifier
  private readonly quietHours: QuietHoursConfig
  private readonly policy: NudgeTierPolicy
  private readonly approvals: NudgeApprovals | undefined
  private readonly executor: NudgeActionExecutor | undefined
  private readonly now: () => number
  private readonly flags: Partial<Record<FeatureFlagName, boolean>>
  private readonly rateLimiter: ConnectorRateLimiter
  private readonly rateLimitOptions: NonNullable<ConnectorLoopOptions['rateLimits']>
  private readonly maxItemsPerPoll: number
  private readonly windowMaxItems: number
  private readonly windowMaxAgeMs: number
  private readonly dedupeTtlMs: number
  private readonly approvalTtlMs: number
  private failures: readonly NudgeDeliveryFailure[] = []

  constructor(options: ConnectorLoopOptions = {}) {
    this.now = options.now ?? Date.now
    this.flags = options.flags ?? {}
    this.inboxService = options.inbox ?? new NudgeInbox({ now: this.now })
    this.dedupe = options.dedupe ?? new InMemoryDedupeStore(this.now)
    this.cursors = options.cursors ?? new InMemoryCursorStore()
    this.notifier = options.notifier ?? NOOP_NUDGE_NOTIFIER
    this.quietHours = normalizeQuietHours(options.quietHours ?? DEFAULT_QUIET_HOURS)
    this.policy =
      options.tierPolicy instanceof NudgeTierPolicy
        ? options.tierPolicy
        : new NudgeTierPolicy(options.tierPolicy)
    this.approvals = options.approvals
    this.executor = options.executor
    this.rateLimiter = new ConnectorRateLimiter(this.now)
    this.rateLimitOptions = options.rateLimits ?? {}

    this.maxItemsPerPoll = options.maxItemsPerPoll ?? MAX_ITEMS_PER_POLL
    if (!Number.isInteger(this.maxItemsPerPoll) || this.maxItemsPerPoll <= 0) {
      throw new ConnectorError('invalid_config', 'maxItemsPerPoll must be a positive integer')
    }
    const maxItems = options.window?.maxItems ?? MAX_WINDOW_ITEMS
    const maxAgeMs = options.window?.maxAgeMs ?? MAX_WINDOW_AGE_MS
    if (!Number.isInteger(maxItems) || maxItems <= 0) {
      throw new ConnectorError('invalid_config', 'window.maxItems must be a positive integer')
    }
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
      throw new ConnectorError('invalid_config', 'window.maxAgeMs must be positive')
    }
    this.windowMaxItems = maxItems
    this.windowMaxAgeMs = maxAgeMs
    this.dedupeTtlMs = options.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS
    if (!Number.isFinite(this.dedupeTtlMs) || this.dedupeTtlMs <= 0) {
      throw new ConnectorError('invalid_config', 'dedupeTtlMs must be positive')
    }
    if (!Number.isFinite(this.approvalTtlMs) || this.approvalTtlMs <= 0) {
      throw new ConnectorError('invalid_config', 'approvalTtlMs must be positive')
    }

    this.ruleEngine = new NudgeRuleEngine(options.rules ?? [])
    for (const connector of options.connectors ?? []) this.register(connector)
  }

  get inbox(): NudgeInbox {
    return this.inboxService
  }

  /** True when the `connectors` flag is on for this loop's overrides. */
  enabled(): boolean {
    return connectorLoopEnabled(this.flags)
  }

  /** Delivery failures from the last run (bounded, ids only). */
  deliveryFailures(): readonly NudgeDeliveryFailure[] {
    return this.failures
  }

  /** Validate and add a connector. A write scope or write tool is refused here. */
  register(connector: Connector): void {
    const id = connector.id
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
      throw new ConnectorError('invalid_connector', 'Connector id is not valid')
    }
    if (this.connectors.has(id)) {
      throw new ConnectorError('invalid_connector', 'A connector with that id is already registered', {
        connectorId: id,
      })
    }
    if (connector.mode !== 'poll' && connector.mode !== 'push') {
      throw new ConnectorError('invalid_connector', 'Connector mode must be poll or push', {
        connectorId: id,
      })
    }
    if (connector.mode === 'poll' && typeof (connector as { poll?: unknown }).poll !== 'function') {
      throw new ConnectorError('invalid_connector', 'A poll connector needs a poll method', {
        connectorId: id,
      })
    }
    if (connector.mode === 'push' && typeof (connector as { accept?: unknown }).accept !== 'function') {
      throw new ConnectorError('invalid_connector', 'A push connector needs an accept method', {
        connectorId: id,
      })
    }
    assertReadOnlyScopes(connector.source, connector.scopes)

    const connectorOverride = this.rateLimitOptions.connectors?.[id]
    const sourceOverride = this.rateLimitOptions.sources?.[connector.source]
    this.ratePolicies.set(
      id,
      resolveRateLimit(connector.source, { ...sourceOverride, ...connectorOverride }),
    )
    this.connectors.set(id, connector)
  }

  /** One tick over every poll connector. Push connectors wait for `deliverPush`. */
  async runOnce(): Promise<readonly ConnectorRunReport[]> {
    const now = this.now()
    if (!this.enabled()) {
      return [...this.connectors.values()].map((connector) => emptyReport(connector, 'flag_disabled'))
    }
    const reports: ConnectorRunReport[] = []
    const failures: NudgeDeliveryFailure[] = []
    for (const connector of this.connectors.values()) {
      if (connector.mode === 'push') {
        reports.push(emptyReport(connector, 'awaiting_push'))
        continue
      }
      const { report, deliveryFailures } = await this.pollConnector(connector, now)
      reports.push(report)
      failures.push(...deliveryFailures)
    }
    this.failures = Object.freeze(failures.slice(0, MAX_DELIVERY_FAILURES))
    return Object.freeze(reports)
  }

  /** Hand a webhook payload to a push connector, then run the same pipeline. */
  async deliverPush(
    connectorId: string,
    payload: unknown,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<ConnectorRunReport> {
    const connector = this.connectors.get(connectorId)
    if (connector === undefined) {
      throw new ConnectorError('invalid_connector', 'No connector with that id is registered', {
        connectorId,
      })
    }
    if (connector.mode !== 'push') {
      throw new ConnectorError('invalid_connector', 'That connector is not a push connector', {
        connectorId,
      })
    }
    if (!this.enabled()) return emptyReport(connector, 'flag_disabled')
    return this.acceptPush(connector, payload, headers)
  }

  /**
   * Deliver notifications that were held by quiet hours (or by an earlier
   * notifier failure). Returns how many were delivered. Inside a quiet window
   * it delivers nothing.
   */
  async flushHeld(): Promise<number> {
    const now = this.now()
    if (!this.enabled()) return 0
    if (isQuietNow(this.quietHours, now)) return 0
    let delivered = 0
    const failures: NudgeDeliveryFailure[] = []
    for (const record of await this.inboxService.heldNotifications()) {
      if (isQuietNow(this.quietHours, now) && !mayNotifyDuringQuiet(this.quietHours, record.priority)) {
        continue
      }
      if (await this.notify(record, now)) delivered += 1
      else failures.push({ nudgeId: record.id, error: 'notifier_failed' })
    }
    this.failures = Object.freeze(failures.slice(0, MAX_DELIVERY_FAILURES))
    return delivered
  }

  /**
   * Execute a proposed action. This is the only mutating entry point, and it
   * refuses without (a) an allowed tier, (b) the executor, and (c) an approved
   * decision whenever the policy asks for one.
   */
  async act(nudgeId: string, requestedBy = 'user:local'): Promise<NudgeActResult> {
    const now = this.now()
    const record = await this.inboxService.get(nudgeId)
    if (record === null) {
      throw new ConnectorError('unknown_nudge', 'No nudge with that id is in the inbox', { nudgeId })
    }
    if (record.status === 'acted') return { nudgeId, executed: false, reason: 'already_acted' }
    if (record.status === 'rejected' || record.status === 'dismissed') {
      return { nudgeId, executed: false, reason: 'nudge_closed' }
    }
    const action = record.action
    if (action === undefined) return { nudgeId, executed: false, reason: 'no_action' }

    const decision = this.policy.decide(action.kind)
    if (!decision.allowed) {
      return {
        nudgeId,
        executed: false,
        tier: decision.tier,
        reason: decision.tier === 'tier4' ? 'read_only_violation' : 'actions_disabled',
      }
    }
    if (this.executor === undefined) {
      return {
        nudgeId,
        executed: false,
        tier: decision.tier,
        approvalStatus: 'not_required',
        reason: 'action_executor_missing',
      }
    }

    let approvalStatus: NudgeActResult['approvalStatus'] = 'not_required'
    let decidedBy = requestedBy
    if (decision.requiresApproval) {
      if (this.approvals === undefined) {
        return {
          nudgeId,
          executed: false,
          tier: decision.tier,
          approvalStatus: 'not_required',
          reason: 'approval_unavailable',
        }
      }
      const outcome = await this.approvals.request({
        nudgeId,
        connectorId: record.connectorId,
        action,
        tier: decision.tier,
        reason: decision.reason,
        requestedAt: now,
        expiresAt: now + this.approvalTtlMs,
      })
      approvalStatus = outcome.outcome
      if (outcome.outcome !== 'approved') {
        await this.inboxService.markRejected(nudgeId, outcome.decidedBy, now)
        return { nudgeId, executed: false, tier: decision.tier, approvalStatus, reason: outcome.outcome }
      }
      decidedBy = outcome.decidedBy
    }

    let executed: { ok: boolean; result?: unknown; error?: string }
    try {
      executed = await this.executor.execute(action, {
        nudgeId,
        tier: decision.tier,
        decidedBy,
        executedAt: now,
      })
    } catch {
      executed = { ok: false, error: 'action_failed' }
    }
    if (!executed.ok) {
      return {
        nudgeId,
        executed: false,
        tier: decision.tier,
        approvalStatus,
        reason: executed.error ?? 'action_failed',
      }
    }
    await this.inboxService.markActed(nudgeId, decidedBy, now)
    return {
      nudgeId,
      executed: true,
      tier: decision.tier,
      approvalStatus,
      ...(executed.result === undefined ? {} : { result: executed.result }),
    }
  }

  /** The bounded recent window, oldest first (visible for diagnostics/tests). */
  recentItems(): readonly ConnectorItem[] {
    return this.windowItems(this.now())
  }

  // -------------------------------------------------------------------------

  private async pollConnector(
    connector: PollConnector,
    now: number,
  ): Promise<{ report: ConnectorRunReport; deliveryFailures: NudgeDeliveryFailure[] }> {
    const policy = this.ratePolicies.get(connector.id)
    if (policy === undefined) {
      return { report: emptyReport(connector, 'connector_failed', { error: 'rate_policy_missing' }), deliveryFailures: [] }
    }
    const verdict = this.rateLimiter.take(connector.id, policy)
    if (!verdict.allowed) {
      return { report: emptyReport(connector, 'rate_limited', { retryAfterMs: verdict.retryAfterMs }), deliveryFailures: [] }
    }

    try {
      const cursor = await this.cursors.get(connector.id)
      const result = await connector.poll({
        cursor: cursor ?? null,
        limit: this.maxItemsPerPoll,
        since: now - this.windowMaxAgeMs,
        now,
      })
      const ingested = await this.ingest(connector, result.items, now)
      await this.cursors.set(connector.id, result.cursor)
      return {
        report: {
          connectorId: connector.id,
          mode: 'poll',
          status: 'polled',
          fetched: ingested.fetched,
          nudges: ingested.nudges,
          duplicates: ingested.duplicates,
          delivered: ingested.delivered,
          held: ingested.held,
        },
        deliveryFailures: ingested.deliveryFailures,
      }
    } catch (error) {
      return {
        report: emptyReport(connector, 'connector_failed', { error: failureLabel(error) }),
        deliveryFailures: [],
      }
    }
  }

  private async acceptPush(
    connector: PushConnector,
    payload: unknown,
    headers: Readonly<Record<string, string>>,
  ): Promise<ConnectorRunReport> {
    const now = this.now()
    const policy = this.ratePolicies.get(connector.id)
    if (policy === undefined) {
      return emptyReport(connector, 'connector_failed', { error: 'rate_policy_missing' })
    }
    const verdict = this.rateLimiter.take(connector.id, policy)
    if (!verdict.allowed) {
      return emptyReport(connector, 'rate_limited', { retryAfterMs: verdict.retryAfterMs })
    }
    try {
      const result = await connector.accept({ payload, headers, now })
      const ingested = await this.ingest(connector, result.items, now)
      this.failures = Object.freeze(ingested.deliveryFailures.slice(0, MAX_DELIVERY_FAILURES))
      return {
        connectorId: connector.id,
        mode: 'push',
        status: 'pushed',
        fetched: ingested.fetched,
        nudges: ingested.nudges,
        duplicates: ingested.duplicates,
        delivered: ingested.delivered,
        held: ingested.held,
      }
    } catch (error) {
      return emptyReport(connector, 'connector_failed', { error: failureLabel(error) })
    }
  }

  private async ingest(
    connector: Connector,
    rawItems: readonly ConnectorItem[],
    now: number,
  ): Promise<{
    fetched: number
    nudges: number
    duplicates: number
    delivered: number
    held: number
    deliveryFailures: NudgeDeliveryFailure[]
  }> {
    const items = this.normalizeItems(connector, rawItems, now)
    this.mergeWindow(items, now)
    const context: RuleContext = { now, items: this.windowItems(now), connectorId: connector.id }

    let nudges = 0
    let duplicates = 0
    let delivered = 0
    let held = 0
    const deliveryFailures: NudgeDeliveryFailure[] = []

    for (const item of items) {
      for (const draft of this.ruleEngine.evaluateItem(item, context)) {
        const claimed = await this.dedupe.claim(draft.dedupeKey, now + this.dedupeTtlMs)
        if (!claimed) {
          duplicates += 1
          continue
        }
        const nudge = toNudge(draft, connector.id, now)
        const { record, duplicate } = await this.inboxService.put(nudge)
        if (duplicate) {
          duplicates += 1
          continue
        }
        nudges += 1
        if (!this.mayDeliver(nudge, now)) {
          held += 1
          continue
        }
        if (!(await this.notify(record, now))) {
          held += 1
          deliveryFailures.push({ nudgeId: nudge.id, error: 'notifier_failed' })
        } else {
          delivered += 1
        }
      }
    }

    return {
      fetched: items.length,
      nudges,
      duplicates,
      delivered,
      held,
      deliveryFailures,
    }
  }

  private normalizeItems(
    connector: Connector,
    rawItems: readonly ConnectorItem[],
    now: number,
  ): readonly ConnectorItem[] {
    const items: ConnectorItem[] = []
    const seen = new Set<string>()
    for (const raw of rawItems) {
      if (items.length >= this.maxItemsPerPoll) break
      if (raw === null || typeof raw !== 'object') continue
      // The connector is the authority for its own identity and source; a
      // returned item cannot relabel itself as another connector.
      if (raw.source !== connector.source) continue
      const externalId = typeof raw.externalId === 'string' ? raw.externalId.trim() : ''
      if (externalId === '' || externalId.length > 256) continue
      if (typeof raw.receivedAt !== 'number' || !Number.isFinite(raw.receivedAt)) continue
      if (raw.receivedAt < 0 || raw.receivedAt > now + 60 * 60 * 1_000) continue
      const item: ConnectorItem = Object.freeze({ ...raw, connectorId: connector.id, externalId })
      const key = windowKey(item)
      if (seen.has(key)) continue
      seen.add(key)
      items.push(item)
    }
    return Object.freeze(items)
  }

  private mergeWindow(items: readonly ConnectorItem[], now: number): void {
    for (const item of items) this.window.set(windowKey(item), item)
    const cutoff = now - this.windowMaxAgeMs
    for (const [key, item] of this.window) {
      if (item.receivedAt < cutoff) this.window.delete(key)
    }
  }

  private windowItems(now: number): readonly ConnectorItem[] {
    const cutoff = now - this.windowMaxAgeMs
    return [...this.window.values()]
      .filter((item) => item.receivedAt >= cutoff)
      .toSorted((left, right) => left.receivedAt - right.receivedAt)
      .slice(-this.windowMaxItems)
  }

  private mayDeliver(nudge: Nudge, now: number): boolean {
    if (!isQuietNow(this.quietHours, now)) return true
    return mayNotifyDuringQuiet(this.quietHours, nudge.priority)
  }

  private async notify(record: NudgeRecord, now: number): Promise<boolean> {
    try {
      await this.notifier.deliver({
        id: record.id,
        ruleId: record.ruleId,
        connectorId: record.connectorId,
        priority: record.priority,
        title: record.title,
        body: record.body,
      })
    } catch {
      return false
    }
    await this.inboxService.markNotified(record.id, now)
    return true
  }
}

function toNudge(draft: NudgeDraft, connectorId: string, now: number): Nudge {
  return Object.freeze({
    id: nudgeIdFor(draft.dedupeKey),
    ruleId: draft.ruleId,
    connectorId,
    priority: draft.priority,
    title: draft.title,
    body: draft.body,
    createdAt: now,
    sourceItemIds: draft.sourceItemIds,
    dedupeKey: draft.dedupeKey,
    ...(draft.action === undefined ? {} : { action: draft.action }),
  })
}
