# @h1bot/contracts

Owner: **S0 (frozen)**. Other sessions may read and import this package but must
never edit it. Need a change? Append a request to `docs/CONTRACT-REQUESTS.md` and
use a local mock until S0 lands it.

## What lives here

- **Ports** (interfaces every session codes against):
  - `HarnessPort` — start/stream/tool/stop over the vendored OpenCode core (S5).
  - `RuntimePort` — durable task runner surface (S4).
  - `SecretsPort` — OS credential store (S6).
  - `PermissionPort` — permission engine + human approval (S6).
  - `EntitlementPort` — plan, bot limit, trial/expiry (S2/S7).
- **Event envelope** — `EventEnvelope<T>` with `id, taskId, botId, seq, type, ts, payload`.
- **Task state** — `TaskState` enum and `TASK_TRANSITIONS` legal-transition table.
- **Error classes** — retryable / needs_approval / fatal.
- **Entitlement shape** — plans, limits, expiry helpers.
- **Pairing codes** — `PairingCode` shape and the `InMemoryPairing` double for
  `POST /devices/pairing-codes`.
- **Account profile** — `AccountProfile` shape and the `InMemoryAccountProfile` double
  for `GET` / `PATCH /account`.
- **Billing sessions** — `CheckoutSession` / `PortalSession` shapes and the
  `InMemoryCheckout` double for `POST /billing/checkout-sessions` and
  `POST /billing/portal-sessions`.
- **Feedback and waitlist** — `FeedbackRequest`/`FeedbackReceipt` and
  `WaitlistRequest`/`WaitlistEntry` for the public `POST /feedback` and
  `POST /waitlist` endpoints (flag `feedback`, `waitlist`).
- **Approval-link relay** — `ApprovalLinkRelayPort` (create link, summary,
  signed decision, desktop long-poll) and `InMemoryApprovalLinkRelay`; the relay
  is a pipe and can never forge an approval (flag `approval-link-relay`).
- **Ports for planned work** — `RunbookCatalogPort`, `ConnectorPort`,
  `MemoryPort`, `BrowserDriverPort`, `ComputerDriverPort`, `TranscriptionPort`,
  each with an in-memory double.
- **Feature flags** — `FEATURE_FLAGS`, `FEATURE_FLAG_NAMES`,
  `DEFAULT_FEATURE_FLAGS` and `isFeatureEnabled`; every flag defaults off.
- **OpenAPI** for `apps/api` — `openapi/api.yaml`.
- **Migration reservations** — `docs/MIGRATIONS.md` (numbers, not files, are
  reserved; a reservation is not a claim that the work is done).
- **Table names** — SQLite (desktop) and Postgres (server) identifiers.
- **In-memory mocks** for every port, so sessions ship in parallel without waiting.

## Build / test

```bash
bun run --filter @h1bot/contracts typecheck
bun run --filter @h1bot/contracts test
```

This is a types-first package: `build` runs the type checker (`tsc --noEmit`).
