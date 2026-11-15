import type { FeatureFlagName, NotificationPort } from '@h1bot/contracts'
import type { RuntimeDatabase } from '@h1bot/runtime'
import {
  AwaitingReplyRule,
  ConnectorLoop,
  MeetingPrepRule,
  NudgeInbox,
  type Connector,
  type ConnectorRunReport,
  type NudgeFilter,
  type NudgeRecord,
  type NudgeRule,
  type QuietHoursConfig,
} from '../../connectors/src/index.js'
import { NotificationPortNudgeNotifier } from './connector-notifier.js'
import {
  SqliteConnectorCursorStore,
  SqliteConnectorDedupeStore,
  SqliteNudgeStore,
} from './connector-store.js'

export interface ConnectorServiceOptions {
  /** The runtime's SQLite handle: inbox, ledger and cursors live there (0012). */
  readonly database: RuntimeDatabase
  /** Poll/push connectors from the host's registry. Empty means nothing to poll. */
  readonly connectors?: readonly Connector[]
  /** Defaults to the two shipped proactive rules (meeting prep, awaiting reply). */
  readonly rules?: readonly NudgeRule[]
  /** The existing notifier; a nudge is delivered through it, never a bespoke path. */
  readonly notifications: NotificationPort
  /** Explicit feature-flag overrides. With none, the `connectors` flag is off. */
  readonly flags?: Partial<Record<FeatureFlagName, boolean>>
  readonly quietHours?: Partial<QuietHoursConfig>
  readonly maxPerConnector?: number
  readonly now?: () => number
}

export interface ConnectorTickResult {
  readonly enabled: boolean
  /** False when a previous tick was still running and this one did nothing. */
  readonly ticked: boolean
  readonly reports: readonly ConnectorRunReport[]
  /** Held nudges handed to the notifier by this tick. */
  readonly delivered: number
}

export interface ConnectorInboxView {
  readonly enabled: boolean
  readonly unread: number
  readonly nudges: readonly NudgeRecord[]
}

/**
 * The wired connector loop (FB9).
 *
 * `tick()` is one scheduler pass: poll every connector, evaluate rules, claim
 * the dedupe key, record the inbox row, then let the notifier deliver it. The
 * loop keeps no state of its own between ticks — inbox rows, claims and cursors
 * are rows in the runtime database — so a restart resumes instead of replaying.
 */
export class ConnectorService {
  readonly loop: ConnectorLoop
  private ticking = false

  constructor(options: ConnectorServiceOptions) {
    const now = options.now ?? Date.now
    this.loop = new ConnectorLoop({
      connectors: options.connectors ?? [],
      rules: options.rules ?? [new MeetingPrepRule(), new AwaitingReplyRule()],
      inbox: new NudgeInbox({
        store: new SqliteNudgeStore(options.database),
        now,
        ...(options.maxPerConnector === undefined ? {} : { maxPerConnector: options.maxPerConnector }),
      }),
      dedupe: new SqliteConnectorDedupeStore(options.database, now),
      cursors: new SqliteConnectorCursorStore(options.database, now),
      notifier: new NotificationPortNudgeNotifier(options.notifications, now),
      flags: options.flags ?? {},
      now,
      ...(options.quietHours === undefined ? {} : { quietHours: options.quietHours }),
    })
  }

  /** True when the `connectors` flag is on for this service's overrides. */
  enabled(): boolean {
    return this.loop.enabled()
  }

  /**
   * One scheduler pass. Overlapping calls are dropped rather than queued, so a
   * slow poll never stacks ticks; the durable state makes the next pass safe.
   */
  async tick(): Promise<ConnectorTickResult> {
    if (!this.loop.enabled()) {
      return { enabled: false, ticked: false, reports: [], delivered: 0 }
    }
    if (this.ticking) return { enabled: true, ticked: false, reports: [], delivered: 0 }
    this.ticking = true
    try {
      const reports = await this.loop.runOnce()
      const delivered = await this.loop.flushHeld()
      return { enabled: true, ticked: true, reports, delivered }
    } finally {
      this.ticking = false
    }
  }

  /** The persisted inbox, newest first. Readable even when the flag is off. */
  async inbox(filter: NudgeFilter = {}): Promise<ConnectorInboxView> {
    const [nudges, unread] = await Promise.all([
      this.loop.inbox.list(filter),
      this.loop.inbox.unreadCount(filter.connectorId),
    ])
    return { enabled: this.enabled(), unread, nudges }
  }

  /** Delivery failures from the last pass, for diagnostics (ids only). */
  deliveryFailures(): ReturnType<ConnectorLoop['deliveryFailures']> {
    return this.loop.deliveryFailures()
  }
}
