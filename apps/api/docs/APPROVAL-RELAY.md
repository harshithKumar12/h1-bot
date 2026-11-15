# Approval relay — email links today, phone push later

**Status: the email channel is built and shipped behind the
`approval-link-relay` feature flag (off by default). The phone/push half at the
end of this document is still design only, and no SMS code exists.**

A1 implements the email flow end to end: `apps/api` mints a single-use link,
mails a redacted summary through a provider adapter, accepts a CSRF-protected
decision from the signed-in account, signs the queued decision with Ed25519, and
`packages/runtime-server` verifies it against a pinned public key before it calls
the same local `decide` path the desktop UI uses. `apps/web` serves the approval
page and the desktop Settings dialog manages the address and sends a test.

## Why a relay is needed

The desktop app runs the bots and owns the approval record. It sits on a
customer's machine behind NAT, often asleep, and its local HTTP endpoint is bound
to loopback. A phone or mailbox cannot reach it, and it must not be exposed to
the internet. For a decision to be recorded, something with a stable address has
to carry the message out and the answer back.

The relay is that pipe. It is **not** an approval authority in the sense that it
can decide on its own: a decision exists only because an authenticated account
POSTed one from the link's page. It can drop, delay or reject traffic. What it
cannot do is make this computer act on a request it never asked about — that is
enforced locally against the capability and the stored binding (see
[What the desktop checks](#what-the-desktop-checks-before-it-acts)).

## What stays local (the source of truth)

- `packages/notifier` builds the redacted `NotificationMessage` and signs local
  decision URLs (`signDecision` / `verifyDecisionRequest`).
- `ApprovalPort` persists the pending request in SQLite. The wait holds no
  promise, socket or thread (HX1).
- `HarnessApprovalService.decide` resolves the durable request and mints the
  single-use scoped token the runtime needs to resume (HX7).
- The desktop keeps two facts in its own settings database:
  `approval.relay.installId` (one per install) and
  `approval.relay.link:<requestId>` (the link it registered, its args hash and
  its expiry). A resolved request is remembered at
  `approval.relay.decided:<requestId>` so a replay is inert even after a restart.

If the relay is down or the flag is off, the local inbox, desktop toast, webhook
and the local decision endpoint still work exactly as before. With the flag off
none of the relay routes exist (they answer `404 unknown_route`).

## Built: the email flow

1. **Register.** On every scheduler tick the desktop registers each open request at
   most once per `(installId, requestId)`. It sends the redacted title/body/`keyArgs`/`riskSummary`/`tool`, the request's
   `argsHash`, an opaque **capability** (HMAC minted with the local approval
   signing key) and the desired link expiry. It never sends raw arguments, a
   message body, a secret or the device credential in a URL.
2. **Mail.** The relay mints a 128-bit single-use token, stores **only its
   SHA-256**, and mails the summary plus
   `${H1BOT_WEB_BASE_URL}/#/approval/<linkId>?token=…`. The text says the link
   works once, when it expires, and that *the computer running the task must be
   online for the decision to be carried out*.
3. **Open.** `GET /approval-links/{id}?token=` renders the summary. It is a pure
   read: however many times it is fetched — a mail scanner prefetches it, a
   preview bot follows it — nothing is decided, and the response carries no
   capability and no argument hash. The token sits after `#`, so it is never
   sent to the server in a request line or leaked in a `Referer` header.
4. **Decide.** Approve/Reject is a `POST` from the page, by the signed-in account
   that owns the link, with a link-scoped CSRF token. The relay checks the CSRF
   token first, then the link token, the account, the status and the expiry. A
   successful decision is stored once and signed with the relay's Ed25519 key.
5. **Collect.** The desktop polls `GET /approval-decisions?installId=…` every
   `H1BOT_APPROVAL_RELAY_POLL_MS` (default 15 s). Each queued decision is
   verified independently; one bad entry never blocks the rest.
6. **Apply.** A decision that passes every check is handed to
   `HarnessApprovalService.decide` with `decidedBy = email:web:<accountId>`,
   which records the decision and mints the scoped approval token for the
   runtime. The link binding is then deleted and the request id remembered.

A decision made while the computer is asleep is queued at the relay and lands on
the first poll after it wakes. **This is why the computer must be online to
execute**: the mailbox records a decision, but only the desktop can perform the
step, and nothing is auto-approved or replayed later if the link has expired in
the meantime.

### What the desktop checks before it acts

In order, otherwise the decision is logged and discarded:

1. the envelope is well-formed and names **this** `installId`;
2. the envelope has not expired;
3. the Ed25519 signature verifies against the public key pinned in the build
   (`H1BOT_APPROVAL_RELAY_PUBLIC_KEY`, base64 SPKI DER);
4. `deviceId` starts with `web:` — this is the email path, not a paired device;
5. a link binding exists for the request, and its `linkId` matches;
6. the link binding has not expired;
7. the envelope's `argsHash` equals the binding's, and the local request's
   `argsHash` still equals it (the arguments did not change while it waited);
8. the envelope's capability equals the HMAC recomputed from
   `installId` + `requestId` + `argsHash`;
9. the request has not already been handled (nonce marker) and is still
   `pending`/`escalated`.

### The capability

`h1bot.approval-capability.v1`, HMAC-SHA256 with the install's approval signing
key over `installId`, `requestId` and `argsHash` — deliberately **not** the
expiry. The API may clamp a requested expiry to its own TTL, so binding the
capability to a timestamp would make every decision fail closed on a small clock
or TTL disagreement. Link expiry is enforced separately from the stored
binding, and is recorded in the contract request.

### Signed payload

The relay signs `h1bot.approval-decision.v1`, line-delimited:

```
capability \n argsHash \n linkId \n requestId \n installId \n deviceId \n
action \n decidedAt \n nonce \n expiresAt
```

The desktop duplicates this tiny canonical formatter next to its verifier, so it
takes no new cross-package dependency; `packages/runtime-server/test/approval-relay.test.ts`
pins the exact string.

### Expiry, replay and single use

- The link token is single use: a `UNIQUE` decision row per link, and the link
  status moves out of `pending`. A second decision gets
  `409 approval_link_already_decided`.
- Expiry is lazy: a read reports `expired` once past the deadline, and the
  decide endpoint is the one place that writes `'expired'` down. Nothing is
  auto-approved on expiry; the local reminder policy resolves the durable row
  and notifies `approval.resolved` with `status: expired`.
- Each queued decision carries a nonce. The desktop consumes a request once; a
  re-delivered envelope is ignored, and a duplicate is not treated as a yes.
- A failed check (bad signature, wrong install, changed arguments, expired link,
  forged capability) is a **no**. There is no fallback to approval.

## Trust model

| Secret | Held by | Purpose |
|---|---|---|
| Link token (128 bits, stored hashed) | only the emailed URL | opens one link; proves the caller received the mail |
| CSRF token (HMAC, 15 min, scoped `decision:<linkId>`) | the page the relay served | proves the POST came from that signed-in page, not a cross-site form |
| Capability (HMAC) | desktop only | proves the desktop asked for this link, for this request, with these arguments |
| Ed25519 signing key | relay only; public key pinned in the desktop | proves a queued decision came from the relay, not from a local attacker |

The desktop and the relay hold different secrets, so a stolen database (token
hashes), a leaked email (link token) or a copied decision envelope (signature)
does not let anyone mint the other piece. A mailbox attacker without the
account's web session cannot decide; an account session without the link token
cannot open the page.

The honest limit of the **email** channel: the relay itself authenticates the
account (session + CSRF) and then signs the decision, so a fully compromised
relay could queue an approval for a request whose capability it was given. The
desktop still refuses forged decisions for requests it never registered, for
another install, for changed arguments, for an expired link and for replays, and
it logs the account id it was told. The unbuilt phone channel restores the
stronger property below, where a device key signs in addition to the capability,
so a compromised relay alone still cannot produce a valid decision.

## Surface (built)

| Method | Path | Caller | Purpose |
|---|---|---|---|
| `POST` | `/approval-links` | desktop device credential | register/refresh one request, mail the link |
| `GET` | `/approval-links/{linkId}?token=` | anyone with the token | redacted summary; never decides |
| `GET` | `/approval-links/{linkId}/decision-context` | account session | summary + link-scoped CSRF token |
| `POST` | `/approval-links/{linkId}/decisions?token=` | account session + CSRF | queue one signed decision |
| `GET` | `/approval-decisions?installId=` | desktop device credential | claim queued decisions once |
| `GET`/`PUT` | `/approval-email/settings` | account session + CSRF | read/save the address |
| `POST` | `/approval-email/test` | account session + CSRF | send a test email (no link) |
| `GET`/`PUT` | `/approval-email` | desktop device credential | device twins of the two above |
| `POST` | `/approval-email/test-send` | desktop device credential | device twin of the test send |

The device twins exist because the desktop has a device credential, not a
browser session, so it cannot hold a CSRF cookie. The account is derived from the
device row exactly as on the existing device routes. `POST /approval-links`,
`GET /approval-decisions` and every state change are rate-limited per
device/account, and every create, resend, mail failure, decision and expiry
writes an `approval_audit_events` row (never a token or a body).

Storage is migration
`apps/api/src/adapters/postgres/migrations/005_approval_links.sql`:
`approval_links` (unique on `(install_id, request_id)`; token stored as a hash),
`approval_decisions` (unique on `link_id`, claim-once delivery),
`approval_email_settings` and `approval_audit_events`.

### Flags and configuration

| Variable | Default | Meaning |
|---|---|---|
| `H1BOT_FEATURE_APPROVAL_LINK_RELAY` | off | without it the routes are absent |
| `H1BOT_APPROVAL_RELAY_SIGNING_KEY` | unset | Ed25519 private key; with the flag on and no key the create/decide calls answer `503 approval_relay_unconfigured` |
| `H1BOT_APPROVAL_LINK_TTL_SECONDS` | 86400 | longest link lifetime; a requested expiry is clamped to `(now + 60 s, now + TTL]` |
| `H1BOT_APPROVAL_CSRF_TTL_SECONDS` | 900 | lifetime of one CSRF token |
| `H1BOT_APPROVAL_CSRF_SECRET` | token secret | HMAC key for CSRF tokens |
| `H1BOT_WEB_BASE_URL` | `https://h1bot.app` | origin of the emailed link |
| `H1BOT_EMAIL_PROVIDER` | `fake` | `fake` (writes to an inspectable outbox, tests) or `http` |
| `H1BOT_EMAIL_FROM` | `approvals@h1bot.local` | envelope sender |
| `H1BOT_EMAIL_API_BASE_URL`, `H1BOT_EMAIL_API_KEY`, `H1BOT_EMAIL_TIMEOUT_MS` | unset / 10000 | the vendor-neutral JSON endpoint |
| `H1BOT_APPROVAL_RELAY_PUBLIC_KEY` | unset (desktop) | pinned key; without it the desktop logs a warning and disables email rather than mailing links it cannot verify |
| `H1BOT_APPROVAL_RELAY_POLL_MS` | 15000 (desktop) | how often queued decisions are claimed |

Email goes through `EmailProviderPort` (`apps/api/src/ports/email-provider.ts`).
No vendor is hardcoded: the HTTP adapter posts a small JSON body to a configured
endpoint, and the fake adapter is what the tests and local development use. If a
send fails the link stays durable and the desktop retries the registration on the
next tick, which mints a fresh token; the previous token stops working, so only
the newest email can open the link.

In the desktop, **Settings → Approval email** shows the address, saves a new one
and sends a test email. The section is hidden when the build has no relay routes
(404) and says to pair the computer when the control plane answers
`409 approval_relay_unpaired`.

## Phone and push (not built)

The same relay is meant to carry phone approvals later. Nothing in this section
exists yet; it is kept so the email channel does not quietly become the design.

- A paired device gets its own key; the phone signs
  `{installId, requestId, action, decidedAt, nonce, expiresAt}` and the desktop
  verifies it against the paired device's public key, **in addition to** the
  capability.
- Delivery is APNs/FCM push or a device-held WebSocket, with the same redacted
  payload. `GET /v1/relay/decisions?installId=` may become a long-poll/SSE
  connection rather than a 15 s poll.
- Proposed storage (separate migration): `relay_installs`, `relay_devices`,
  `relay_requests`, `relay_decisions`.
- Revoking a lost phone deletes its device key; a decision signed with it is then
  rejected. Device keys live in the platform keystore.
- Optional confidentiality: encrypt the payload to the phone key and the
  decision to the install key, leaving the relay with routing metadata only. Not
  required for the integrity guarantees above and not implemented.
- SMS is not implemented. A future SMS channel would sit behind the same
  account/decision interface and stay off by default; email is the only channel
  that ships.

## Threat notes

| Threat | Mitigation |
|---|---|
| Mail scanner or link preview decides | `GET` is a pure read; a decision is a CSRF-protected `POST` by a signed-in account |
| Cross-site form posts a decision | CSRF token scoped to the link, checked before the token and account |
| Wrong account opens someone else's link | account id must equal the link's account, even with a valid token |
| Stolen email link | the token alone only renders a summary; deciding needs the account's session |
| Replay of an old decision | one decision row per link, nonce marker on the desktop, binding deleted after use |
| Relay fabricates a decision for an unregistered request | no capability and no binding; refused |
| Changed arguments while waiting | `argsHash` in the envelope, the binding and the local request must all match |
| Forged or tampered envelope | Ed25519 against a key pinned in the build; any edit breaks it |
| Link outlives its usefulness | server TTL, the desktop's own cap (12 h), and the stored binding's expiry |
| Relay leaks content | the mail and the summary carry only the redacted `NotificationMessage`; no raw args, body or secret |
| Relay down or laptop asleep | local channels keep working; the link is retried each tick; a queued decision lands on the next poll |
| A decision races the local UI | one durable resolve wins; the other gets "already decided" and the UI shows the final state |

## Live verification

A1 was asked to prove the whole path with a real email provider, a browser sign-in
and a running desktop build. **It was not run: this machine has no real email
provider credentials.** The only `.env` on disk in this workspace belongs to an
unrelated worktree and holds a model-provider key only; there are no
`H1BOT_EMAIL_*`, relay signing key or control-plane credentials. No PASS is
claimed, and `docs/qa/screens/approval-relay` was not created.

| Step | Status |
|---|---|
| 1. Start `apps/api` against PGlite or Postgres | NOT RUN |
| 2. Configure the real email provider | NOT RUN |
| 3. Trigger one approval from a running desktop build | NOT RUN |
| 4. Receive the email | NOT RUN |
| 5. Open the link in a browser | NOT RUN |
| 6. Sign in as the account | NOT RUN |
| 7. Decide (approve) | NOT RUN |
| 8. Confirm the desktop polls, verifies and executes exactly once via the scoped token | NOT RUN |
| 9. Repeat with an expired link | NOT RUN |
| 10. Repeat with a replayed link | NOT RUN |
| 11. Screenshot each step into `docs/qa/screens/approval-relay` | NOT RUN |

The fake-provider tests in `apps/api/test/approval-links.test.ts` and
`packages/runtime-server/test/approval-relay*.test.ts` are the only executed
evidence; see `docs/PROGRESS.md` (C1). HX17 is unticked until this table can be
run.

## What this deliberately does not do

- No phone app, push provider, SMS or hosted decision API beyond the routes
  above.
- No multi-user routing or approval delegation; one account, its installs.
- No payload encryption.
- No attempt to hold a harness step alive while waiting, and no promise that a
  decision executes while the computer is offline. The relay only shortens the
  time until a durable decision exists.
