# Control-plane API (apps/api)

- **Owner session:** S2
- **Checklist items:** A1–A9
- **Contract:** implements `packages/contracts/openapi/api.yaml` (frozen). Do not edit
  the contract; requests go to `docs/CONTRACT-REQUESTS.md`.

Accounts, device pairing, entitlement, logout, billing webhook and download links.
Postgres only; forward-only migrations. The website never executes tasks here.

## Layering

```
src/app.ts                     HTTP routes (thin), error mapping, no framework
src/services/*                 use cases: auth, device, entitlement, billing
src/domain/*                   pure rules: plan limits, expiry, billing transitions,
                               signed download URLs
src/ports/*                    internal ports: ApiStore, PaymentProviderPort
src/adapters/memory-store.ts   in-memory ApiStore for tests/local
src/adapters/postgres/*        Postgres ApiStore + migration runner + SQL
src/adapters/payment/*         provider registry + FakePaymentProvider
src/security/*                 scrypt passwords, HMAC tokens, refresh hashes
```

Everything is injected through `createApi({ store, payment, config })`, so tests
run the real handlers with no socket and no database.

## Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/account/signup` | – | Creates the account, starts the 10-day trial, returns the session + pairing code |
| POST | `/account/login` | – | Returns a new session + pairing code |
| GET | `/account` | bearer | `{ name, email }` for the signed-in account |
| PATCH | `/account` | bearer | Partial update of `name` / `email`; 400 `email_taken` |
| POST | `/logout` | bearer | Revokes exactly this session |
| GET | `/device` | bearer | Active devices only |
| POST | `/device/pair` | bearer | Exchanges a pairing code for a device row |
| DELETE | `/device/{deviceId}` | bearer | Revoke; 404 when not paired |
| GET | `/entitlement` | bearer | Plan, limits, trial end, expiry state |
| POST | `/billing-webhook` | signature | `X-Signature`; idempotent per `(provider, event id)` |
| POST | `/billing/checkout-sessions` | bearer | 201 `{ url, expiresAt }` for `monthly` / `yearly`; writes nothing |
| GET | `/downloads` | – | Signed `.dmg` / `.exe` URLs |

All timestamps are **epoch milliseconds**. Errors are `{ code, message }`.

## Plans (from `PLAN_CATALOG` in contracts)

| Plan | Bots | Devices | Notes |
|---|---|---|---|
| Trial | 2 | 2 | 10 days from sign-up |
| Free | 2 | 2 | No self-service downgrade endpoint yet |
| Monthly (299) | 10 | 3 | automation + integrations |
| Yearly (2599) | 50 | 5 | automation + integrations |

Expiry is computed at read time (`effectiveStatus`), so there is no cron job to
miss: a lapsed trial/period reports `status: "expired"`, and the contract helpers
`canCreateBot` / `canStartTask` return false. Nothing is deleted — history stays
readable.

## Billing adapter

`PaymentProviderPort` has `verifySignature(input)`, `parseEvent(rawBody)` and
`createCheckoutSession({ accountId, email, plan })`.
`FakePaymentProvider` (the only adapter shipped) verifies
`X-Signature: sha256=<hex HMAC-SHA256 of the raw body>` and understands the
contract envelope `{ id, type, provider, data }` with
`data = { accountId, plan, providerSubscriptionId, periodEndsAt }`. For checkout
it returns `H1BOT_CHECKOUT_BASE_URL/checkout/<plan>?session=<id>` with an expiry
`H1BOT_CHECKOUT_TTL_SECONDS` ahead; it never charges anything.

Event types: `subscription.activated`, `subscription.renewed`,
`subscription.cancelled`, `subscription.expired`, `payment.failed`. The event id
is claimed in `webhook_events` inside the same transaction that applies the
change, so a failed apply can be retried and a replay is a no-op.
A real provider is added by implementing the port and registering it in
`src/adapters/payment/index.ts`; no route/domain changes are needed.

Checkout is stateless on purpose: the endpoint mints a URL and writes nothing, so
a cancelled checkout leaves no half-open subscription. The plan becomes active
only when the provider posts `subscription.activated` / `.renewed`.

## Migrations

Forward-only SQL in `src/adapters/postgres/migrations/NNN_name.sql`.

```bash
bun run migrate          # applies pending migrations (needs DATABASE_URL)
```

The runner records `(id, checksum, applied_at)` in `migrations`. It refuses to
run when an applied file changed, disappeared, or when a new file would be
back-filled before an applied one. Each migration runs in its own transaction.

## Commands

```bash
bun run --filter @h1bot/api typecheck
bun run --filter @h1bot/api test
bun run --filter @h1bot/api lint
cd apps/api && bun run migrate    # DATABASE_URL required
cd apps/api && bun run serve      # DATABASE_URL required
```

Tests use the in-memory store and an embedded Postgres (PGlite) that applies the
real migration SQL and runs every Postgres statement. To run the shared store
suite against a live server:

```bash
H1BOT_TEST_DATABASE_URL=postgres://... bun test test/store-contract.test.ts
```

That database is truncated first; point it at a scratch database only.

## Open assumptions

- The bot registry lives in the desktop SQLite database; the server has no
  bots/tasks endpoints (not in the contract). `botsUsed` is therefore the stored
  mirror (0 until a reporting path exists), and S4/S7 enforce limits locally with
  the contract helpers. See `docs/PROGRESS.md` (S2 notes).
- `sessions` is a local table addition (logout must revoke one session); it is now
  part of `POSTGRES_TABLES` in the contract.
- `AuthSession` carries `pairingCode` / `pairingCodeExpiresAt` as a local
  extension. The contract now offers `POST /devices/pairing-codes` instead; this
  API does not serve that path yet (single-use redemption needs stored state), so
  signup/login keep returning the fields until it does.
- Sign-up has no name field, so `accounts.name` (migration `002`) starts empty and
  `PATCH /account` fills it in.
- A taken email on `PATCH /account` returns `400 email_taken` because the contract
  lists `400` (not `409`) for that operation.
- Trial expiry reports `plan: "trial"`, `status: "expired"` (does not silently
  fall back to Free); whether Free is the post-trial fallback is open in the PRD.
