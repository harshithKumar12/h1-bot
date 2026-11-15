# @h1bot/connectors

The connector-driven nudge loop (FB9). Poll or push connectors read Gmail and
Calendar **read-only**, rules turn what they see into nudges (e.g. "a meeting
starts in 45 minutes and there is no agenda or related email"), and every nudge
lands in an in-app inbox and, outside quiet hours, in the notifier.

Nothing in this package runs in a shipped path yet: the loop sits behind the
`connectors` feature flag, which defaults to **off** in
`packages/contracts/src/flags/feature-flags.ts`. It is a library with tests; it
is not wired into `packages/runtime-server` or the desktop.

## What it never does

- **No writes through a connector.** A connector's scopes must be in the
  read-only allow-list (`READ_ONLY_SCOPES`) and the only callable MCP tools are
  `READ_TOOLS` (`gmail_list_messages`, `calendar_list_events`). Both are checked
  before registration and before every call.
- **No secrets.** Credentials stay behind contracts' `ConnectorPort`; this
  package passes a connector id, a tool name and arguments. Errors are typed
  codes (`ConnectorError`) and never carry a provider message, URL, header or
  payload.
- **No acting without a human.** A nudge may *propose* an action. `act()` refuses
  unless the tier policy allows it, an executor is wired and — whenever the
  policy asks — an approval decision is `approved`. `connector_write` is tier4
  and permanently blocked.
- **No message bodies.** `ConnectorItem` is metadata only (subject, sender,
  direction, timestamps, bounded snippet). Rules and notifications see that
  metadata, not the mailbox.

## Quick start

```ts
import {
  CalendarConnector,
  ConnectorLoop,
  GmailConnector,
  MeetingPrepRule,
  AwaitingReplyRule,
  RecordingNudgeNotifier, // or your host notifier
} from '@h1bot/connectors'
import { InMemoryConnectors } from '@h1bot/contracts'

// `port` is the user's connector registry/invocation port from packages/contracts.
const port = new InMemoryConnectors()

const loop = new ConnectorLoop({
  connectors: [
    new GmailConnector({ connectorId: 'gmail-main', port, userEmail: 'you@example.test' }),
    new CalendarConnector({ connectorId: 'calendar-main', port }),
  ],
  rules: [new MeetingPrepRule(), new AwaitingReplyRule()],
  notifier: new RecordingNudgeNotifier(),
  flags: { connectors: true }, // opt in for this build only
  quietHours: { enabled: true, start: '22:00', end: '07:00', timeZone: 'Asia/Kolkata' },
})

const reports = await loop.runOnce() // one tick
const held = await loop.flushHeld() // release quiet-hours holds later
const inbox = await loop.inbox.list({ status: 'unread' })
```

With no `flags` override `runOnce()` returns `skippedReason: 'flag_disabled'`
for every connector and performs no fetch, no rule evaluation and no delivery.

## Pieces

| Module | Role |
|---|---|
| `types.ts` | `Connector`, `PollConnector`, `PushConnector`, `ConnectorItem`, `Nudge`, reports, ports |
| `mcp-connectors.ts` | `GmailConnector` / `CalendarConnector` over `ConnectorPort`; one read tool per poll |
| `items.ts` | pure mappers for Gmail/Calendar rows into bounded `ConnectorItem`s |
| `scopes.ts` | read-only scope/tool allow-lists, per-source rate limits and the ceiling |
| `rate-limit.ts` | process-local fixed window + minimum gap, keyed per connector |
| `dedupe.ts` | claim-once ledger for `dedupeKey` with TTL |
| `quiet-hours.ts` | IANA-zone quiet window, optional urgent bypass |
| `rules.ts` | `MeetingPrepRule`, `AwaitingReplyRule`, `NudgeRuleEngine` |
| `inbox.ts` | `NudgeInbox` + `NudgeStore` (in-app inbox, second dedupe layer, cap) |
| `notifier.ts` | `NudgeNotifier` port; no-op, recording and failing doubles |
| `approvals.ts` | action → risk tier table, autonomy ladder, fail-closed approver |
| `flags.ts` | `connectors` flag read via `isFeatureEnabled` |
| `loop.ts` | `ConnectorLoop`: `runOnce`, `deliverPush`, `flushHeld`, `act` |

## Poll and push

A **poll** connector (`mode: 'poll'`) is asked on each tick with
`{ cursor, limit, since, now }` and returns `{ items, cursor }`. The loop keeps
one opaque cursor per connector id and passes it back on the next poll.

A **push** connector (`mode: 'push'`) is handed a webhook payload through
`loop.deliverPush(connectorId, payload, headers)`; `accept()` authenticates the
payload itself (shared secret, HMAC) and returns the same `{ items, cursor }`.
Scopes, rules, dedupe and quiet hours run identically afterwards. Both paths
share the rate limiter, so a burst of webhooks cannot exceed the policy either.

## Dedupe, inbox and the window

- The **dedupe ledger** claims `dedupeKey` before a nudge is recorded. Two polls
  that see the same meeting (same `dedupeKey`) produce one nudge; the second is
  counted in `report.duplicates`.
- The **inbox** is the record of every nudge, quiet hours or not. It enforces a
  second dedupe by `dedupeKey` and a hard per-connector cap
  (`MAX_NUDGES_PER_CONNECTOR = 500`, terminal rows evicted first).
- The **recent window** is bounded in time and size (`window.maxAgeMs`,
  `window.maxItems`) and shared across connectors, so a calendar rule can see
  the email that counts as prep even when Gmail was polled first in the same
  tick. Items from another source, with an empty id, or dated more than an hour
  in the future are dropped, and an item cannot relabel itself as another
  connector.

## Quiet hours

Inside the window the nudge is still recorded in the inbox but the notifier is
not called. `flushHeld()` releases held notifications once the window is over
(it returns `0` inside the window). A `high` priority nudge may break through
only when `allowUrgent` is explicitly enabled. A notifier failure leaves the
record held and reports `{ nudgeId, error: 'notifier_failed' }` from
`deliveryFailures()`, so the next `flushHeld()` retries it.

## Approvals and `act()`

```ts
import { NudgeTierPolicy, DenyAllNudgeApprovals } from '@h1bot/connectors'

const loop = new ConnectorLoop({
  // ...
  tierPolicy: new NudgeTierPolicy({ autonomy: 'act_within_limits' }),
  approvals: myApprovalSurface, // NudgeApprovals
  executor: myTaskStarter, // NudgeActionExecutor
})

const result = await loop.act(nudgeId)
```

| Action | Tier | Default `act_within_limits` |
|---|---|---|
| `start_task` | tier2 | allowed, needs approval |
| `draft_reply` | tier2 | allowed, needs approval |
| `connector_write` | tier4 | **blocked, no approval can allow it** |

The autonomy ladder reuses contracts' `AutonomyLevel` names: `suggest_only`
(all actions refused), `draft_and_wait` (asks always), `act_within_limits`
(asks from tier2 up), `act_and_report` (runs tier2 without asking). With no
approver wired the loop fails closed (`approval_unavailable`); with no executor
it returns `action_executor_missing`. An executor failure leaves the nudge open.

## Wiring a host

The package deliberately exposes ports instead of reaching into the runtime:

- **Connectors**: build `GmailConnector`/`CalendarConnector` from a
  `ConnectorPort` whose registry holds the user's own OAuth credential. Nothing
  in this package stores or logs that credential.
- **Inbox**: pass a `NudgeStore` backed by SQLite to `new NudgeInbox({ store })`,
  or keep using `loop.inbox` with the in-memory default for a single session.
- **Dedupe**: pass a `DedupeStore` if claims must survive a restart.
- **Notifier**: implement `NudgeNotifier.deliver()` and call
  `loop.flushHeld()` from the existing scheduler tick.
- **Approvals/executor**: implement `NudgeApprovals.request()` and
  `NudgeActionExecutor.execute()`. The executor must never call a connector.

## Honest limits

- **Not wired.** Nothing in `packages/runtime-server`, the desktop or
  `apps/api` imports this package yet, and the desktop has no inbox UI. FB9 stays
  unticked in `CHECKLIST.md` until that exists.
- **Real Gmail/Calendar not exercised here.** Tests use fake connectors and
  contracts' `InMemoryConnectors`; no live mailbox or Google account was used, so
  a real MCP round-trip (`gmail_list_messages` / `calendar_list_events` against
  the user's credential) is unverified.
- **No persistence shipped.** The inbox, dedupe ledger and cursors default to
  memory. Persisting them needs a desktop SQLite migration from S4 — `0013` is
  the next free number in `docs/MIGRATIONS.md` and P1 (`0012`) already covers
  port bookkeeping only.
- **Nudge notifications are a local port.** `NotificationPort` in contracts is
  approval-specific (`taskId`/`botId` and a closed `NOTIFICATION_KINDS`), so the
  out-of-app nudge notifier is a separate `NudgeNotifier`. A request for a
  task-less nudge kind is in `docs/CONTRACT-REQUESTS.md`.
- **Rate limits are per process.** The desktop loop is the only caller today; a
  second process would have its own counters.
- **Rules are heuristics.** `MeetingPrepRule` uses shared title words, attendee
  matching and prep keywords; `AwaitingReplyRule` looks for a later outbound
  message on the thread. Both are deterministic and bounded, not an LLM.

## Tests

```bash
cd packages/connectors
bun test
bun run typecheck
bun run lint
```

`test/` covers the mappers, scopes and tools, the rate limiter, dedupe, quiet
hours (including the urgent bypass), both rules, the tier table and `act()`, the
inbox transitions and cap, and an end-to-end loop over fake poll/push connectors:
flag off, poll → rule → inbox → notifier, dedupe across polls, rate-limit skip,
failure isolation, quiet-hours hold + `flushHeld`, notifier-failure retry, push
authentication, cursor reuse, spoofed items and the bounded window.
