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
- **OpenAPI** for `apps/api` — `openapi/api.yaml`.
- **Table names** — SQLite (desktop) and Postgres (server) identifiers.
- **In-memory mocks** for every port, so sessions ship in parallel without waiting.

## Build / test

```bash
bun run --filter @h1bot/contracts typecheck
bun run --filter @h1bot/contracts test
```

This is a types-first package: `build` runs the type checker (`tsc --noEmit`).
