# Contract requests

`packages/contracts` is frozen and owned by S0. Use this file to request a change:
append a new entry at the bottom, keep using a local mock until S0 lands it, and do not
edit the package yourself.

Template:

```md
## <short title>

- **Requested by:** <session id, e.g. S5>
- **Date:** <YYYY-MM-DD>
- **Contract:** <port / type / OpenAPI operation / table name>
- **Change:** <what should be added, changed or removed>
- **Why:** <the concrete blocker this unblocks>
- **Current workaround:** <mock or local type you are using meanwhile>
- **Breaking?** <yes/no, and who else is affected>
```

---

## Add `sessions` to `POSTGRES_TABLES`

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** `POSTGRES_TABLES` in `packages/contracts/src/db/table-names.ts`
- **Change:** add `sessions` (server-side auth sessions) to the list.
- **Why:** `POST /logout` must invalidate exactly the current session. Access
  tokens are session-bound, so the server needs a session row (account, refresh
  token hash, expiry, revoked-at). Revoking every token for an account on logout
  would sign the user out of every device — not what the contract says.
- **Current workaround:** the table is created by
  `apps/api/src/adapters/postgres/migrations/001_init.sql` as `sessions`; no
  duplicate or temporary name is used, so landing the contract change is a
  one-line edit for S0.
- **Breaking?** No. Additive to a constant table list; no existing table is renamed.
- **Status:** landed in `b0a3069` (`POSTGRES_TABLES` now lists `sessions`). The
  schema already used that name, so nothing changed in `apps/api`.

## `AuthSession`: pairing code for the device flow

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** OpenAPI `AuthSession` (or a new `POST /device/pairing-code` operation)
- **Change:** add optional `pairingCode` (`string`) and `pairingCodeExpiresAt`
  (`int64`, epoch ms) to `AuthSession`; alternatively add an authenticated
  operation that mints a short-lived pairing code.
- **Why:** `POST /device/pair` requires `PairRequest.code`, but nothing in the
  contract issues that code. The endpoint is bearer-authenticated, so the code is
  generated right after sign-in/login and exchanged by the desktop.
- **Current workaround:** `POST /account/signup` and `POST /account/login` return
  the two extra fields (OpenAPI 3.1 allows additional properties). They are HMAC
  signed, account-bound and expire after 10 minutes; only a code matching the
  bearer account is accepted.
- **Breaking?** No. Additive optional fields; no client is required to read them.
- **Status:** landed in `b0a3069` as a separate operation — `POST
  /devices/pairing-codes` returning `PairingCode { code, expiresAt }` — instead of
  extra `AuthSession` fields. Implemented in `apps/api`: signup/login no longer
  return pairing fields, and the operation now serves single-use codes. Clients
  should use `POST /devices/pairing-codes`.

---

## Add `pairing_codes` to `POSTGRES_TABLES`

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** `POSTGRES_TABLES` in `packages/contracts/src/db/table-names.ts`
- **Change:** add `pairing_codes` (one-time device pairing codes) to the list.
- **Why:** `POST /devices/pairing-codes` must attach a code hash to an account and
  record created/expires/used timestamps; the hash column lives in a dedicated
  table because `pairing_codes` is a many-per-account history (used/expired rows
  stay for auditing) rather than a single column on `accounts`.
- **Current workaround:** the table is created by
  `apps/api/src/adapters/postgres/migrations/003_pairing_codes.sql` with the
  contract name `pairing_codes`; no temporary or alternative name is used, so
  landing the contract change is a one-line edit for S0.
- **Breaking?** No. Additive to a constant table list; no existing table is renamed.
- **Status:** landed in `4cf262e` (`POSTGRES_TABLES` now lists `pairing_codes`);
  the schema already used that name, so `apps/api` needed no change.

---

## `429` responses for the pairing operations

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** OpenAPI `POST /devices/pairing-codes` and `POST /device/pair`
- **Change:** document `429` (`ApiError` `code: rate_limited`, `Retry-After` header)
  on both operations, ideally via a reusable `TooManyRequests` response component.
- **Why:** creating codes is limited per account and failed redemptions per IP, so
  a well-behaved client must be able to back off. Without the response in the
  spec, a generated client may treat it as an unknown status.
- **Current workaround:** `apps/api` already returns `429 rate_limited` with
  `Retry-After`; no client code has been generated yet, so nothing breaks today.
- **Breaking?** No. Additive response documentation.
- **Status:** landed in `4cf262e` as a reusable `TooManyRequests` response on both
  operations; `apps/api` already returned that shape.

---

## Not a request: billing portal (added by S0)

`4cf262e` also added `POST /billing/portal-sessions` and `PortalSession` on S0's own
initiative (no entry above). S2 implements it in `apps/api`; nothing was removed
from this backlog to make room for it.

---

## Checkout session for plan upgrades — landed (S0c, `880fa32`)

- **Requested by:** S1
- **Date:** 2026-11-04
- **Contract:** OpenAPI `POST /billing/checkout-sessions` (new operation), plus the
  `InMemoryCheckout` double
- **Change:** Add an operation that takes a `plan` (`monthly` | `yearly`) and returns a
  hosted `CheckoutSession { url, expiresAt }` the browser can redirect to.
- **Why:** The website's billing page (`/billing`) can show the current plan and the
  renewal date, but it had no way to start a paid upgrade. Only `billing-webhook`
  (provider → server) existed, so the plan buttons shipped disabled.
- **Status:** Shipped as requested. The billing page now calls the operation; the Free
  card stays disabled because there is still no downgrade operation.
- **Breaking?** No. Additive operation; only S1 (web) consumes it now, S2 implements it.

## Account profile read and update — landed (S0c, `880fa32`)

- **Requested by:** S1
- **Date:** 2026-11-04
- **Contract:** OpenAPI `GET /account` / `PATCH /account`, plus `InMemoryAccountProfile`
- **Change:** Expose the signed-in user's display name and email for read and edit.
- **Why:** CHECKLIST W5 needs the account page to show the user's details, not just plan,
  device count and sign-out state.
- **Status:** Shipped as requested. `/account` shows and edits both fields; `PATCH` sends
  only what changed, and an `ApiError` is surfaced verbatim.
- **Breaking?** No. Additive; affects S1 (web) and the S2 account service.

## Remaining gap: no downgrade or cancel operation

- **Requested by:** S1
- **Date:** 2026-11-04
- **Contract:** OpenAPI `POST /billing/cancel` or a `plan: "free"` option on
  `checkout-sessions` (whichever S2 prefers)
- **Change:** A way for a paid account to move back to Free, or to stop the renewal.
- **Why:** The billing page can now upgrade, but the Free card must stay disabled: there
  is no operation that downgrades or cancels, and inventing one locally would misreport
  the account's state.
- **Current workaround:** The Free card renders disabled with a short note; nothing is
  sent.
- **Breaking?** No. Additive; S1 and S2.

---

## `RuntimePort.appendEvent` for automation events

- **Requested by:** S8
- **Date:** 2026-11-05
- **Contract:** `RuntimePort` in `packages/contracts/src/ports/runtime.ts`
- **Change:** add `appendEvent(taskId, event: EventEnvelope): Promise<void>` (or a
  narrowly typed `appendEvent(taskId, type, payload)`), so a component other than the
  runner can write an event into the durable task history.
- **Why:** workflow/trigger progress (trigger accepted, workflow started, step
  checkpointed, workflow done/failed) belongs in the same per-task event history that
  V2/V4 render. Today `RuntimePort` only exposes `history`/`subscribe`; the automation
  package can checkpoint but cannot append a domain event, so those steps are invisible
  after a restart unless they are encoded inside checkpoint state.
- **Current workaround:** `AutomationEventSink` / `InMemoryEventBus` in
  `packages/automation/src/registry.ts`. Events are emitted in-process and covered by
  tests, but they are not durable and do not appear in `RuntimePort.history` or
  `subscribe`.
- **Breaking?** No. Additive method; the S4 in-memory and SQLite implementations need
  to implement it.

## Device credential on `POST /device/pair`

- **Requested by:** L7
- **Date:** 2026-11-10
- **Contract:** OpenAPI `POST /device/pair`; `Device` response; `securitySchemes`
- **Change:** return the newly paired device's own credential with the device:
  add `credential` (`string`) and `credentialExpiresAt` (`int64`, epoch ms) to
  the `200` response (for example a `PairedDevice` schema extending `Device`).
  Document that `POST /device/pair` may be called without a bearer token (the
  single-use code is the proof), and that a device bearer token is accepted on
  `GET /account`, `GET /device` and `GET /entitlement`.
- **Why:** `POST /device/pair` currently requires a signed-in session and
  returns a `Device` with no credential, so the app that just paired has no
  durable way to call the control plane afterwards. The documented protocol
  (see `docs/release/PAIRING.md`) makes the **app** redeem the code and receive
  its own device credential; the website must never redeem it. Without a device
  token the runtime still needs `H1BOT_CONTROL_PLANE_TOKEN` from the
  environment, which violates P14/P15 (secrets stay in the OS store).
- **Current workaround:** implemented additively in `apps/api` without editing
  `packages/contracts`: the pair response carries
  `{ ...Device, credential, credentialExpiresAt }`, and a stateless
  HMAC-signed device token (`typ: "device"`, `sub`, `did`, `iat`, `exp`) is
  accepted as a bearer on the three read operations above. Every request also
  checks the device row, so revocation is immediate. OpenAPI 3.1 permits the
  extra response properties, so generated clients ignore them until S0 lands
  the schema.
- **Breaking?** No. Additive response properties and an additive optional auth
  scheme; existing session-authenticated clients keep working.

---

## SQLite table names for automation state

- **Requested by:** S8
- **Date:** 2026-11-05
- **Contract:** `SQLITE_TABLES` in `packages/contracts/src/db/table-names.ts`
- **Change:** add the desktop-local tables automation needs, for example
  `automation_workflows`, `automation_triggers`, `automation_agents`,
  `automation_memory`, and `automation_trigger_ledger` (final names up to S0/S4).
- **Why:** workflow/trigger/agent definitions, M1 memory records and the webhook/tick
  dedupe ledger must survive a restart. X1/X9 webhook and external-trigger dedupe is
  only correct if the last delivery/cursor is durable; today the ledger is in memory.
- **Current workaround:** in-memory `WorkflowRegistry`, `TriggerRegistry`,
  `AgentRegistry`, `InMemoryMemoryStore` and `InMemoryTriggerLedger` in
  `packages/automation/src`. The package accepts injected store/ledger interfaces, so
  a SQLite-backed implementation can land without changing callers.
- **Breaking?** No. Additive table names; the S4 schema owns the migration.

---

## Read-only workspace file tree for the desktop Files tab

- **Requested by:** S3
- **Date:** 2026-11-08
- **Contract:** new local-API operation, e.g. `GET /workspace/files?botId=…&path=…`
  returning directories and files (name, relative path, kind, size, modified-at),
  roots limited to the bot's `workspaceDir`.
- **Change:** add the operation and its response type so the renderer can list a bot's
  workspace. Read-only, no content fetch is needed yet.
- **Why:** the desktop's right pane has a Files tab that should show what the bot can
  see. Without the route the tab can only explain that the runtime does not report
  files, which makes the pane look unfinished.
- **Current workaround:** `apps/desktop/src/renderer/components/workspace/SidePanel.tsx`
  renders an honest empty state ("Workspace files are not available yet") plus the
  workspace path. No guessed tree and no client-side `fs` access.
- **Breaking?** No. Additive operation; S7 owns the implementation. The path guard must
  stay server-side (no renderer filesystem access).

## MCP server list for the desktop Integrations tab

- **Requested by:** S3
- **Date:** 2026-11-08
- **Contract:** new local-API operation, e.g. `GET /mcp/servers` returning
  `{ id, name, transport, status, tools }` for configured MCP servers, plus the existing
  plan gate on the server.
- **Change:** expose the configured server list (and connection state) for read-only
  display.
- **Why:** the desktop's Integrations tab is meant to show connected servers. The
  runtime currently reports only the count of plugins, so the tab has nothing real to
  render.
- **Current workaround:** `SidePanel.tsx` renders "No integrations configured" (or the
  paid-plan lock) and explains that the runtime does not report servers yet. The
  `Plugins` dialog still shows the real plugin count.
- **Breaking?** No. Additive operation; S7 owns the implementation.

## Device-pairing status for the browser hand-off

- **Requested by:** S3
- **Date:** 2026-11-08
- **Contract:** a read operation for a pairing code's state, e.g.
  `GET /devices/pairing-codes/{code}` returning `pending | approved | expired | used`,
  or an SSE/event notification on the local service.
- **Change:** let the desktop observe approval instead of asking the user to confirm it.
- **Why:** after sign-in the desktop opens the account page in the browser, but it cannot
  see whether the browser finished pairing. `POST /devices/pairing-codes` only mints the
  code, so `DeviceAuthorizationPage` has to offer a manual "I approved it" button. That
  is a workaround for a missing read, not a design choice.
- **Current workaround:** the manual confirmation button and the code's `expiresAt`
  countdown; the desktop never claims pairing succeeded on its own.
- **Breaking?** No. Additive read operation or event; S2/S7 own it.

---

## Add `automation_templates` to `SQLITE_TABLES`

- **Requested by:** L2
- **Date:** 2026-11-07
- **Contract:** `SQLITE_TABLES` in `packages/contracts/src/db/table-names.ts`
- **Change:** add `automation_templates` to the list.
- **Why:** S8's X8 reusable task templates were only in memory, so a user-defined
  template disappeared on restart while workflows and triggers survived. S7b
  persists them beside the other automation definitions; `DurableRuntime.verify()`
  only requires the tables it knows, so the extra table is inert until the contract
  lists it.
- **Current workaround:** the table is created by the local forward-only migration
  `packages/runtime/src/migrations.ts` (`0004_automation_templates`, appended, never
  editing shipped `0003`), using the contract name `automation_templates` with no
  temporary alias. `SqliteAutomationStore` in `packages/runtime-server` reads and
  writes it through the synchronous runtime handle.
- **Breaking?** No. Additive table name; only the S4 schema prefix is affected.
- **Status:** open — filed by L2 with the `0004` migration in place.

## Not a request: the C0 contract surface landed on `c0-contracts`

- **Landed by:** C0 (contracts and docs only), based on `main` at `7b030a5`.
- **OpenAPI:** `POST /feedback`, `POST /waitlist`, `POST /approval-links`,
  `GET /approval-links/{linkId}`, `POST /approval-links/{linkId}/decisions`
  and the desktop long-poll `GET /approval-decisions`.
- **Ports with in-memory doubles:** `RunbookCatalogPort`, `ConnectorPort`,
  `MemoryPort`, `BrowserDriverPort`, `ComputerDriverPort`, `TranscriptionPort`,
  plus `ApprovalLinkRelayPort`.
- **Flags:** `feedback`, `waitlist`, `approval-link-relay`, `runbook-catalog`,
  `connectors`, `memory`, `browser-driver`, `computer-driver`, `transcription` —
  all default off in `DEFAULT_FEATURE_FLAGS`.
- **Migrations:** numbers only, reserved in `docs/MIGRATIONS.md` — api `004`
  (F1) and `005` (A1); runtime `0010` (R1), `0011` (M1), `0012` (P1). No SQL
  file was added.
- **Still needed from the owning sessions:** implement the routes in `apps/api`
  behind their flags, wire the ports into the runtime/automation paths, and add
  the reserved migrations when the work lands. Nothing above is a claim that
  those features run today.

---

## A1: approval-relay fields, tables and device-authenticated email routes

- **Requested by:** C1 (A1)
- **Date:** 2026-11-15
- **Contract:** `ApprovalLinkRelayPort` / `ApprovalLinkCreateInput`,
  `ApprovalDecisionEnvelope`; OpenAPI `approval-links` operations; `POSTGRES_TABLES`.
- **Change:**
  1. `ApprovalLinkCreateInput` gains `argsHash` (`string`, required) and keeps
     `expiresAt` as the desktop-chosen link deadline. `argsHash` is what the
     desktop re-checks before it acts, so the relay must echo it unchanged.
  2. `ApprovalDecisionEnvelope` gains `linkId`, `capability` and `argsHash`. They
     are covered by the relay's Ed25519 signature over the canonical payload
     `h1bot.approval-decision.v1` (line-delimited: capability, argsHash, linkId,
     requestId, installId, deviceId, action, decidedAt, nonce, expiresAt).
  3. Email decisions carry `deviceId = "web:<accountId>"`; a paired device would
     carry its own id. The desktop rejects any other prefix on this path.
  4. The create response is a strict superset of `ApprovalLink`: add
     `emailedTo` (`string | null`), `emailSent` (`boolean`) and `resent`
     (`boolean`). The poll response repeats `linkId`, `capability` and
     `argsHash` inside each queued decision.
  5. New OpenAPI operations: `GET /approval-links/{linkId}/decision-context`
     (signed-in account, returns the summary plus a link-scoped CSRF token) and
     device-credential twins of the email settings:
     `GET /approval-email`, `PUT /approval-email`,
     `POST /approval-email/test-send`. The browser keeps
     `GET/PUT /approval-email/settings` and `POST /approval-email/test`, which
     require a session and a CSRF token. A device credential cannot hold a
     cookie, so CSRF is inapplicable on the twins; the account is derived from
     the device row exactly as on the existing device routes.
  6. New tables, created by `apps/api/src/adapters/postgres/migrations/005_approval_links.sql`:
     `approval_links` (unique on `(install_id, request_id)`, token stored as a
     SHA-256 hash), `approval_decisions` (unique on `link_id`, claim-once
     delivery), `approval_email_settings` and `approval_audit_events`.
- **Why:** the email flow is the first shipped channel of the relay, and the
  desktop has only a device credential. Without `argsHash` in the create body
  the relay cannot bind the exact arguments; without the device twins the
  desktop cannot read or change the address without a browser session.
- **Current workaround:** none needed; the API implements all of the above and
  the web client is hand-written (`apps/web/src/api/approval.ts`) rather than
  generated, so the extra fields do not appear in the generated types yet.
- **Breaking?** No. Additive fields, operations and tables. `argsHash` is
  required only by `apps/api`, which is the sole implementation; the contract
  type should make it required so another implementation cannot forget it.
- **Status:** open — filed with the A1 implementation.

## Fix: invalid YAML in the frozen `api.yaml`

- **Requested by:** C1 (A1)
- **Date:** 2026-11-15
- **Contract:** `packages/contracts/openapi/api.yaml`, line 375
  (`GET /approval-links/{linkId}`, `200` description).
- **Change:** a one-line YAML repair. The exact diff on
  `packages/contracts/openapi/api.yaml` (`git diff c0-contracts --stat` is one
  file, one line):

  ```diff
  -          description: Approval summary, including `status: expired` after the deadline
  +          description: 'Approval summary, including `status: expired` after the deadline'
  ```

  YAML parses the second backticked colon as a nested mapping, so the whole
  document fails with `YAMLParseError: Nested mappings are not allowed in compact
  mappings`. The repair is a single-quoted YAML scalar; the text is byte-for-byte
  the same and no endpoint, field, schema or behaviour is added or changed.
- **Why:** `bun run generate:api` in `apps/web` could not read the contract at
  all, which blocks the web build for every session, not just A1.
- **Current workaround:** none; this is a one-line syntax fix with no semantic
  change, made directly because it blocks the build. `packages/contracts` is
  otherwise untouched.
- **Breaking?** No. Same text, valid YAML.
- **Status:** fixed in the A1 branch; S0 should keep the wording.

