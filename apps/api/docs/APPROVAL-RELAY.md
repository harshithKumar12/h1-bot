# Approval relay — design

**Status: design only. Nothing in this document is built.** WP-C ships the
local channels and the authenticated local decision endpoint; the phone path
described here is the missing piece that makes "approve from your phone" honest.

## Why a relay is needed

The desktop app runs the bots and owns the approval record. It sits on a
customer's machine behind NAT, often asleep, and its local HTTP endpoint is
bound to loopback. A phone cannot reach it, and it must not be exposed to the
internet. For a phone to record a decision, something with a stable address has
to carry the message out and the answer back.

The relay is that pipe. It is **not** an approval authority: it may drop,
delay or reject traffic, but it must never be able to fabricate an approval.

## What is already local (and stays the source of truth)

- `packages/notifier` builds the redacted `NotificationMessage`, delivers it to
  desktop/inbox/webhook/email, and signs the decision link
  (`signDecision` / `verifyDecisionRequest`).
- `ApprovalPort` (WP-B) persists the pending request in SQLite. The wait holds
  no promise, socket or thread (HX1).
- `InboxService.decideWithResult` resolves the durable request and returns the
  single-use scoped token the runtime needs to resume.

The relay only accelerates *delivery to a human*. If it is down or absent, the
local inbox, desktop toast, webhook and email still work.

## Trust model

Three parties, three keys:

| Party | Holds | Can do |
|---|---|---|
| Desktop (install) | install private key (OS credential store) | mint per-request capabilities, verify phone signatures, record decisions |
| Phone (paired device) | own device private key | sign a decision for a request it was shown |
| Relay | public keys, redacted request metadata, pending envelopes | route, queue, drop; **cannot forge a decision** |

The attack to prevent is "whoever controls the relay approves on the customer's
behalf". Two independent checks stop that:

1. The phone signs `{installId, requestId, action, decidedAt, nonce, expiresAt}`
   with its device key. The desktop verifies against the paired device public
   key. The relay never holds a device private key.
2. The request envelope the phone echoes back contains the **capability** the
   desktop minted for that request (`requestId`, expiry, HMAC by the install
   key). The desktop checks its own MAC. The relay cannot mint one.

Either check alone is insufficient (a stolen device or a compromised relay);
together they mean an approval needs both a paired phone and the desktop's own
capability.

## Flow

1. **Enroll.** The desktop pairs with the relay the same way it pairs with the
   control plane today (`pairing_codes`): a short code binds `installId` to
   `accountId` and uploads the install public key. A phone pairs to the account
   and uploads its device public key.
2. **Register a pending request.** When policy returns Ask and the bundle is
   persisted, the desktop mints a capability for the request
   (`requestId`, `expiresAt`, HMAC with the install key) and calls
   `PUT /v1/relay/requests/{requestId}` with:
   - `requestId`, `taskId`, `botId`, `kind`, `expiresAt`, `createdAt`
   - the notification title and body already produced by
     `buildApprovalNotification` (redacted by construction: no full arguments,
     no message body, no secret)
   - the redacted `keyArgs`, `riskSummary`, `tool`
   - the capability and the install signature over the envelope.
3. **Notify.** The relay pushes to the account's paired phones (APNs/FCM, or a
   device-held WebSocket). The payload is the same redacted message.
4. **Decide.** The phone shows Approve/Reject, signs the decision envelope and
   calls `POST /v1/relay/requests/{requestId}/decision`. The relay checks the
   device signature, records the envelope and marks the request answered.
5. **Collect.** The desktop holds a single long-poll/SSE connection
   `GET /v1/relay/decisions?installId=...` only while it wants push. On receipt
   it verifies the device signature and its own capability, then calls
   `InboxService.decideWithResult(requestId, outcome, decidedBy)`.
6. **Settle.** The desktop deletes the relay request and the relay drops the
   envelope after a short retention window.

A decision that arrives while the desktop is closed is queued at the relay and
delivered on the next connection. Once the desktop records it, the durable
approval row is the truth; a second copy is rejected as already decided.

## Replay and expiry

- Every capability names one request and one expiry; the desktop consumes it
  once (the approval row moves out of `pending`).
- A decision envelope carries a nonce and `decidedAt`; the desktop rejects a
  repeated `(requestId, nonce)`.
- Expired requests fail closed: the phone sees 410, the desktop's reminder
  policy expires the record and notifies `approval.resolved` with
  `status: expired`. Nothing is auto-approved.
- The relay rejects envelopes older than the request expiry and deletes
  answered requests.

## Minimal relay surface

All routes require account authentication, except the pair/redeem calls that
use the existing pairing code.

| Method | Path | Caller | Purpose |
|---|---|---|---|
| `POST` | `/v1/relay/installs` | desktop | bind `installId`, public key |
| `PUT` | `/v1/relay/requests/{requestId}` | desktop | register/refresh a pending request |
| `GET` | `/v1/relay/requests` | phone | list pending requests for the account |
| `POST` | `/v1/relay/requests/{requestId}/decision` | phone | signed decision |
| `GET` | `/v1/relay/decisions` | desktop | collect decisions (long-poll/SSE) |
| `DELETE` | `/v1/relay/requests/{requestId}` | desktop | clear after resolve |
| `DELETE` | `/v1/relay/devices/{deviceId}` | desktop/account | revoke a lost phone |

Suggested storage (new `apps/api` Postgres migration, not `packages/contracts`):
`relay_installs(install_id, account_id, public_key, created_at, revoked_at)`,
`relay_devices(device_id, account_id, public_key, name, created_at,
revoked_at)`, `relay_requests(request_id, install_id, account_id, payload,
capability, expires_at, answered_at, created_at)`,
`relay_decisions(request_id, device_id, envelope, nonce, created_at)`.

## Threat notes

| Threat | Mitigation |
|---|---|
| Relay operator forges an approval | needs the install key for the capability and the device key for the envelope |
| Stolen phone | revoke the device key; pending decisions signed by it are rejected |
| Replay of an old decision | nonce + single-use capability + request expiry |
| Relay leaks message content | payload is the redacted `NotificationMessage`; no args, body or secret is sent |
| Relay down / laptop asleep | local channels keep working; the inbox queue is durable |
| Someone scans the relay for requests | account authentication plus per-install ids; no public listing |
| A decision races a local decision | one durable resolve wins; the other gets "already decided" and the UI shows the final state |

Confidentiality option: encrypt the message payload to the phone's public key
and the decision to the install key, leaving the relay with routing metadata
only. That is the strongest variant, at the cost of a key exchange per device.
It is not required for the integrity guarantees above.

## What this design deliberately does not do

- No relay code, routes, tables or migrations are added by WP-C.
- No push provider integration (APNs/FCM) and no hosted approval web page.
- No multi-user routing or approval delegation; one account, its paired
  devices, its installs.
- No change to `packages/contracts`: the relay speaks the existing
  `NotificationMessage` and `ApprovalPort` vocabulary.
- No attempt to keep a harness step alive while waiting. The relay only shortens
  the time until a durable decision exists.

## Open questions

1. Is the relay part of the existing VPS control plane or a separate service?
   It carries customer notification metadata and needs a retention policy.
2. Push credentials (APNs/FCM) add another vendor and secret store; is email or
   a PWA notification acceptable for the first release?
3. Device keys on iOS/Android: platform keystore only, or a passkey on top?
4. Retention: how long may an unanswered request and its redacted payload live
   on the relay? The approval's own `expiresAt` is the natural upper bound.
