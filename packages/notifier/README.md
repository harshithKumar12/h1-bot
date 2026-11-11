# @h1bot/notifier

Notification delivery for durable approvals (HX3) and their reminders and
escalations (HX4). One `NotificationService` implements the frozen
`NotificationPort` and fans a message out to desktop, in-app inbox, webhook and
email adapters.

The package owns **transport and rendering only**. It does not decide policy,
mint approval tokens, or resume a run: those belong to `packages/safety` and
`packages/runtime`. A notification never carries a message body, a secret or a
raw prompt.

## Quick start

```ts
import {
  DesktopChannel,
  EmailChannel,
  InboxChannel,
  InMemoryInboxStore,
  WebhookChannel,
  NotificationService,
} from '@h1bot/notifier'

const inbox = new InMemoryInboxStore()
const service = new NotificationService({
  channels: [
    new DesktopChannel({ toast: (message) => showNativeToast(message.title, message.body) }),
    new InboxChannel({ store: inbox }),
    new WebhookChannel({ url: process.env.H1BOT_WEBHOOK_URL!, secret: process.env.H1BOT_WEBHOOK_SECRET! }),
    new EmailChannel({ to: 'owner@example.test', transport: smtpTransport }),
  ],
})

const deliveries = await service.send(message)
```

`send(message, channels?)` returns one `NotificationDelivery` per channel. A
failure is a delivery with `ok: false` and a short `error` code; it is never a
throw, so one dead transport does not hide the others. `list({ taskId,
requestId })` returns the delivery history, newest last.

## Channels

| Channel | Adapter | Injected dependency | Notes |
|---|---|---|---|
| `desktop` | `DesktopChannel` | `toast(message)` | The app renders the toast. The package never imports Electron. |
| `inbox` | `InboxChannel` | `InboxStore` | Writes the local queue. `InboxService` is the read/decision side. |
| `webhook` | `WebhookChannel` | `{ url, secret, fetch?, timeoutMs? }` | `POST` JSON with `x-h1bot-signature`; non-2xx, timeout and transport errors are failures. |
| `email` | `EmailChannel` | `{ to, transport }` | Plain-text body with tool, key arguments, risk summary and the decision links. |

### Webhook signature

The header is `x-h1bot-signature`; the value is the HMAC-SHA256 hex of the
**exact raw body** keyed by the configured secret:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'
import { signWebhookBody } from '@h1bot/notifier'

const expected = signWebhookBody(secret, rawBody)
// compare with timingSafeEqual over equal-length buffers
```

The body and the secret are never logged. A receiver must verify the raw bytes
before parsing; `JSON.parse` and re-serialising would change the bytes.

### Dedupe

`NotificationService` dedupes by `message.dedupeKey ?? message.id`. The claim is
persisted in the injected `DeliveryStore` (default `InMemoryDeliveryStore`), so
a retry, a second scheduler tick or a process restart does not deliver the same
key twice. A message with neither a key nor an id is not deduped. When every
channel failed, the key is released so the next attempt can still deliver.

The desktop app backs `DeliveryStore` with the `notifications` table (migration
`0009`, unique index on `dedupe_key`). This package ships the in-memory default
only.

## Approval messages

`buildApprovalNotification(request, { kind, decisionUrl })` turns an
`ApprovalRequestRecord` into a message:

- `kind` is `request`, `reminder`, `escalation` or `resolved`.
- `keyArgs` comes from an allow-list (`host`, `path`, `recipient`, `amount`).
  A `url` argument contributes only its host and path — its query and fragment
  are dropped because a signed URL's query is a credential. Everything else in
  the arguments stays in the execution layer.
- `riskSummary` is the tier plus the policy's summary; `requestId` is set.
- `request`/`reminder`/`escalation` carry `approve` and `reject` actions with
  URLs from `decisionUrl(requestId, action)`. A `resolved` message carries no
  actions: re-offering Approve on a rejected request would be a lie.
- `dedupeKey` is `approval:<requestId>:<kind>`.

## The authenticated decision flow

The links in a notification are the whole of the phone-free path:

1. `decisionUrl` points at the local authenticated endpoint, e.g.
   `http://127.0.0.1:PORT/approvals/decision`.
2. `buildDecisionUrl(baseUrl, { requestId, action, expiresAt }, key)` signs the
   three fields and appends `requestId`, `action`, `expiresAt` and `signature`.
3. The endpoint reads the query into
   `verifyDecisionRequest({ requestId, action, expiresAt, signature }, key, now)`.
   It returns `{ ok: true, payload }` or `{ ok: false, reason }` where reason is
   `expired`, `bad_signature` or `invalid`. Comparison is timing-safe and the
   signature is checked over a fixed field order.
4. On success the endpoint maps the action with `decisionOutcome(action)` and
   calls `InboxService.decideWithResult(requestId, outcome, decidedBy)`. That
   resolves the durable `ApprovalPort` request and marks the queue item decided.
   The returned `ApprovalDecision` carries the single-use scoped token the
   runtime needs to resume.
5. Nothing is held open while the request waits: no promise, socket or timer.
   The decision is a persisted row; a fresh harness step resumes from it
   (HX1/HX7).

`InboxService.decide(...)` implements `ApprovalInboxPort`; `decideWithResult`
is the variant the endpoint uses because it needs the token.

The endpoint must bind to loopback (or be behind the app's authenticated
bridge), check the signature **before** touching the approval store, and answer
410 for `expired`. The signing key is per-install and must not be committed.

## Reminders and escalation

`dueNotifications(requests, now, policy)` is pure. With
`{ reminderAfterMs, escalateAfterMs }` it returns at most one intent per open
request: `reminder` once the first threshold passes, `escalation` once the
second passes. A tick that first runs after both thresholds sends the
escalation, not both. A record that is already `escalated` yields the escalation
intent immediately; decided and expired requests produce nothing.

`NotificationScheduler.tick(now)` sends the due intents through
`NotificationService` and remembers what it sent in-process. The message's
`dedupeKey` plus the persisted `DeliveryStore` is the durable guarantee. There
is no timer: the runtime calls `tick` from its existing scheduler. A nudge that
reached no channel is retried on the next tick.

Escalating the *durable* request (`ApprovalPort.escalate`) is the caller's job
(WP-B). Whether the caller ticks first and then escalates, or escalates and then
ticks, the human still receives one escalation notice for the request: the
dedupe key is per request and stage.

## Configuration

| Setting | Where |
|---|---|
| Desktop toast | `DesktopChannel({ toast })` — passed by `apps/desktop` |
| Inbox storage | `InboxChannel({ store })`, `InboxService({ store, approvals })` |
| Webhook | `WebhookChannel({ url, secret, timeoutMs })`; default timeout 10 s |
| Email | `EmailChannel({ to, transport })`; `transport.send({ to, subject, text, html? })` |
| Reminder thresholds | `ReminderPolicy` chosen by the runtime, not here |
| Signing key | `signDecision` / `verifyDecisionRequest`, injected by the app |

## Honest limits

- **Phone approval is not implemented here.** This package can mail or webhook a
  link, but a phone approving a local bot needs a cloud relay: the laptop is
  behind NAT and may be asleep. The design is in
  `apps/api/docs/APPROVAL-RELAY.md`; it is a design document, not built code.
- **The webhook is one shot.** Failures are reported, not retried; retry policy
  belongs to the caller (the dedupe ledger makes a retry safe).
- **Email is rendered text.** No templates, attachments or bounce handling.
- **Stores are process-local by default.** `InMemoryInboxStore` and
  `InMemoryDeliveryStore` lose state on restart; the desktop supplies the SQLite
  implementations over migration `0009`.
- **The scheduler's sent-set is in-memory.** Cross-restart dedupe relies on the
  persisted `DeliveryStore`; if a custom store forgets claims, a reminder can
  repeat.
- **No retry backoff, no channel priority, no digesting.** A bundle is one
  message because the bundle creator builds one message.

## Tests

`bun test packages/notifier/test` covers fan-out to all four channels, dedupe,
webhook signatures (right and wrong key), non-2xx as a reported failure,
reminder then escalation on a fake clock, decision-signature round-trip,
expired and tampered links, key-argument redaction, and inbox decisions through
`ApprovalPort`.
