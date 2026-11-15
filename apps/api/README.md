# Control-plane API (apps/api)

- **Owner session:** S2
- **Checklist items:** A1–A9
- **Contract:** implements `packages/contracts/openapi/api.yaml` (frozen). Do not edit
  the contract; requests go to `docs/CONTRACT-REQUESTS.md`.

Accounts, device pairing, entitlement, logout, billing webhook and download links.
Postgres only; forward-only migrations. The website never executes tasks here.

## Layering

```
├── src/app.ts                     HTTP routes (thin), error mapping, no framework
├── src/services/*                 use cases: auth, device, pairing, entitlement, billing
├── src/domain/*                   pure rules: plan limits, expiry, billing transitions,
│                                  signed download URLs
├── src/ports/*                    internal ports: ApiStore, PaymentProviderPort
├── src/adapters/memory-store.ts   in-memory ApiStore for tests/local
├── src/adapters/postgres/*        Postgres ApiStore + migration runner + SQL
├── src/adapters/payment/*         provider registry + FakePaymentProvider
├── src/security/*                 scrypt passwords, HMAC tokens, pairing-code hashes
├── src/http/rate-limit.ts         in-process fixed-window limiter (pairing only)
├── src/http/client-ip.ts          caller address, honouring trusted proxy hops
```

Everything is injected through `createApi({ store, payment, config })`, so tests
run the real handlers with no socket and no database.

## Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/account/signup` | – | Creates the account, starts the 10-day trial, returns the session |
| POST | `/account/login` | – | Returns a new session |
| GET | `/account` | bearer | `{ name, email }` for the signed-in account |
| PATCH | `/account` | bearer | Partial update of `name` / `email`; 400 `email_taken` |
| POST | `/logout` | bearer | Revokes exactly this session |
| GET | `/device` | bearer | Active devices only |
| POST | `/devices/pairing-codes` | bearer | 201 `{ code, expiresAt }`; invalidates older unused codes |
| POST | `/device/pair` | bearer | Redeems a code once, then creates the device row |
| DELETE | `/device/{deviceId}` | bearer | Revoke; 404 when not paired |
| GET | `/entitlement` | bearer | Plan, limits, trial end, expiry state |
| POST | `/billing-webhook` | signature | `X-Signature`; idempotent per `(provider, event id)` |
| POST | `/billing/checkout-sessions` | bearer | 201 `{ url, expiresAt }` for `monthly` / `yearly`; writes nothing |
| POST | `/billing/portal-sessions` | bearer | 201 `{ url, expiresAt }` for the provider's hosted billing portal; writes nothing |
| GET | `/downloads` | – | Signed `.dmg` / `.exe` URLs |
| POST | `/feedback` | – | S11, flag-gated: `{ category, message, email?, appVersion? }` |
| POST | `/waitlist` | – | S11, flag-gated: `{ email, note? }`; deduped, 200 when already joined |
| POST | `/waitlist/remove` | – | S11, flag-gated: always `{ status: "ok" }` |
| GET | `/admin/feedback.csv` | admin bearer | S11, flag-gated CSV export |
| GET | `/admin/waitlist.csv` | admin bearer | S11, flag-gated CSV export |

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

`PaymentProviderPort` has `verifySignature(input)`, `parseEvent(rawBody)`,
`createCheckoutSession({ accountId, email, plan })` and
`createPortalSession({ accountId, email })`.
`FakePaymentProvider` (the only adapter shipped) verifies
`X-Signature: sha256=<hex HMAC-SHA256 of the raw body>` and understands the
contract envelope `{ id, type, provider, data }` with
`data = { accountId, plan, providerSubscriptionId, periodEndsAt }`. For checkout
it returns `H1BOT_CHECKOUT_BASE_URL/checkout/<plan>?session=<id>` with an expiry
`H1BOT_CHECKOUT_TTL_SECONDS` ahead; the portal uses
`H1BOT_CHECKOUT_BASE_URL/portal/<account id>?session=<id>` and the same expiry.
Neither page charges anything.

Event types: `subscription.activated`, `subscription.renewed`,
`subscription.cancelled`, `subscription.expired`, `payment.failed`. The event id
is claimed in `webhook_events` inside the same transaction that applies the
change, so a failed apply can be retried and a replay is a no-op.
A real provider is added by implementing the port and registering it in
`src/adapters/payment/index.ts`; no route/domain changes are needed.

Checkout and portal sessions are stateless on purpose: the endpoints mint a URL
and write nothing, so a cancelled checkout leaves no half-open subscription. The
plan becomes active only when the provider posts `subscription.activated` /
`.renewed`.

## Pairing flow

`POST /devices/pairing-codes` mints a one-time code for the signed-in account:
10 characters from `ABCDEFGHJKMNPQRSTVWXYZ23456789` (no `I`, `L`, `O`, `U`, `0`,
`1`, so it can be read off a screen and typed without guessing), generated with
`crypto.randomInt`. The TTL is `H1BOT_PAIRING_CODE_TTL_SECONDS` (default 600).

Only an HMAC-SHA256 hash keyed by `H1BOT_PAIRING_SECRET` is stored, in
`pairing_codes` (account, hash, created/expires/used timestamps). The plaintext
code exists only in the 201 response. Minting a new code marks the account's
older unused codes as used, so at most one code is live per account.

`POST /device/pair` redeems with a single conditional update
(`used_at IS NULL AND expires_at > now`), so two parallel requests cannot both
win. Missing, wrong, expired, used and other-account codes all return the same
`400 pairing_code_invalid` with one message. The redemption, the device-limit
and duplicate-name checks and the insert share one transaction: a `409` rolls
the consumption back, so the user frees a slot (or renames the computer) and
retries with the same code.

Rate limits are in-process fixed windows (`src/http/rate-limit.ts`): 5 creations
per 10 minutes per account, 10 failed redemptions per minute per IP (a success
resets the IP window). Exceeding them is `429 rate_limited` with `Retry-After`.

The per-IP bucket uses the socket peer address, so a direct caller cannot pick a
bucket with `X-Forwarded-For`. Behind a reverse proxy, set
`H1BOT_TRUSTED_PROXY_HOPS` to the number of proxies you run (default `0`, which
ignores the header): with `N` hops the resolver takes the `N`-th entry from the
right of the chain, which is the address the outermost trusted proxy appended.
Values that are not plain non-negative integers fall back to `0`. See
`src/http/client-ip.ts`.

## Feedback and waitlist (S11)

Both features are off by default. Set `H1BOT_FEEDBACK_ENABLED=true` to mount the
five routes above; the page flag on the website is `VITE_FEEDBACK=true`. Production
refuses to start with the flag on when `H1BOT_FEEDBACK_ADMIN_TOKEN` is empty (the
token is read from the environment only and never logged). Rate limits are
process-local like the pairing limits: 5 requests / 10 minutes per IP on the three
public forms and 30 / minute on the export. Storage is the `FeedbackStore` port
(`src/feedback/store.ts`), with the Postgres adapter wired in `bin/serve.ts`.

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
- `pairing_codes` is now part of `POSTGRES_TABLES`, and both pairing operations
  document `429` through the contract's `TooManyRequests` response.
- `H1BOT_TRUSTED_PROXY_HOPS` is the deployment's statement about its own
  topology. Set it to the real proxy count; set it too high and a direct caller
  can spoof the extra hop. `0` (the default) never reads `X-Forwarded-For`.
- Pairing-code rate limits are process-local, so with N API instances the effective
  limit is N × the documented one. Fine for a short-lived secret; moving the
  counters to Postgres would need another table (not in the contract).
- Sign-up has no name field, so `accounts.name` (migration `002`) starts empty and
  `PATCH /account` fills it in.
- A taken email on `PATCH /account` returns `400 email_taken` because the contract
  lists `400` (not `409`) for that operation.
- Trial expiry reports `plan: "trial"`, `status: "expired"` (does not silently
  fall back to Free); whether Free is the post-trial fallback is open in the PRD.
