# Architecture decisions

Recorded here are the notable decisions made on H1BOT that are not already
coded into `packages/contracts` or obvious from an implementation file. They are
kept short and reference the code that implements them.

---

## (1) After the trial lapses the account falls back to Free — bots stay, extras become read-only

- **Date:** 2026-11-07
- **Made by:** L2 (leftovers)
- **Where it lands:**
  - `apps/api/src/domain/entitlement.ts` — `toEntitlement` maps a lapsed trial
    (`status === 'trial'` and `trialEndsAt <= now`) to `plan: 'free'`,
    `status: 'active'`, with `trialEndsAt`/`periodEndsAt` nulled. Limits come from
    `PLAN_CATALOG.free` (2 bots, 2 devices, no automation/integrations).
    `botsUsed` is still echoed so the client sees the local bot count.
  - `packages/runtime-server/src/server.ts` — `botIsWritable`/`requireWritableBot`
    gate `POST /api/tasks` and `tasks/:id/start|resume`. `DurableRuntime.listBots()`
    is ordered `created_at ASC`, so when more bots exist than `botLimit`, the oldest
    `botLimit` stay writable and the rest are read-only with a 403
    `bot_read_only`. The task history of a read-only bot is never hidden.
- **Why:** the 10-day trial (`PLAN_CATALOG.trial.trialDays` = 10) turns into the
  free tier when it ends, not into a blocked account: the user keeps working, but
  only within Free's allowance, and a local bot that no longer fits is not deleted.
  Deleting user data on a plan change would be hostile and irreversible.
- **Scope:** trial only. A paid plan that lapses keeps its own `expired` semantics
  (new bots/tasks blocked, history readable) — unchanged.

## (2) Payment provider is Razorpay, priced in INR

- **Date:** 2026-11-07
- **Made by:** L2 (leftovers), at the user's explicit choice for the ₹299/₹2599 plans
- **Where it lands:**
  - `apps/api/src/adapters/payment/razorpay-provider.ts` — `RazorpayPaymentProvider`
    implements the shared `PaymentProviderPort`.
  - `apps/api/src/adapters/payment/index.ts` — adapter registry; `razorpay` is
    selected when `H1BOT_PAYMENT_PROVIDER=razorpay`.
  - `apps/api/src/config.ts` — `payment.razorpay` is populated only when the
    provider is `razorpay`; key material and plan ids come from env
    (`H1BOT_RAZORPAY_KEY_ID/KEY_SECRET/WEBHOOK_SECRET/MONTHLY_PLAN_ID/YEARLY_PLAN_ID`)
    and are never logged or committed.
  - `apps/api/src/ports/payment-provider.ts` + `services/billing.ts` — the port's
    `parseEvent` now receives `headers` so the adapter can honour Razorpay's
    `x-razorpay-signature` and `x-razorpay-event-id` headers.
- **Razorpay-specific facts:**
  - Webhook signature is HMAC-SHA256 (hex) of the raw body keyed by the webhook
    secret, sent in `X-Razorpay-Signature`; there is no shared `X-Signature`.
  - Checkout is `POST /v1/subscriptions` (Basic auth `keyId:keySecret`), which
    returns a hosted `short_url`; the plan comes from the env plan ids and
    `total_count` (120 months / 10 years). `notes` carries `accountId`/`plan`/
    `email` back into every webhook so the subscription resolves without
    cross-referencing the Razorpay dashboard.
  - `subscription.charged` maps to `subscription.renewed`; `current_end` (epoch
    seconds) becomes `periodEndsAt` (ms).
- **Fallback:** `H1BOT_PAYMENT_PROVIDER` still defaults to `fake`; a real provider
  only activates when explicitly configured.

## (3) Razorpay has no hosted billing portal — use a configured URL or fail honestly

- **Date:** 2026-11-07
- **Made by:** L2 (leftovers)
- **Where it lands:** `razorpay-provider.ts` — `createPortalSession` returns the
  value of `H1BOT_RAZORPAY_PORTAL_URL` when set, and throws a clear error when it
  is not. There is no Razorpay equivalent of Stripe's billing portal, so inventing
  one locally would misreport the account state; plan changes still arrive as
  webhooks.
- **Why:** the API's generic `POST /billing/portal-sessions` must behave
  predictably. For Razorpay, "no portal configured" is an honest, catchable
  condition rather than a silent stub.
---

# Decisions

Architecture decision records for the questions `docs/PRD.md` and `docs/design.md`
left open. Each entry records the decision, why, and what it means for code that
already exists. Written by S10 (QA / release candidate) from the answers given on
2026-11-07; the implementation status lines are the part to trust when planning
work, not the decision text.

| # | Question | Decision | Date |
|---|---|---|---|
| 1 | What happens when the trial ends | Drop to Free (2 bots); bots beyond the limit become read-only; history stays | 2026-11-07 |
| 2 | Currency and payment provider | INR + Razorpay | 2026-11-07 |
| 3 | Where the control plane runs | Single VPS, Docker Compose: Caddy (auto-TLS) → web + API, Postgres 17 in a container with a volume | 2026-11-07 |

---

## 1. Trial expiry drops the account to Free

**Context.** `docs/PRD.md` lists a 10-day trial and a Free plan with 2 bots, and
leaves open "whether this is the post-trial fallback". Without a decision an
expired account has no plan at all, and the product has to either delete data or
freeze it.

**Decision.** When the trial ends the account becomes Free: bot limit 2. Bots
beyond the limit are **read-only** — they can be opened, their history and
diagnostics can be read, and they can be deleted, but they cannot start a task or
change configuration. Nothing is deleted. History stays readable at every plan
state, which is already a PRD success criterion (`"Expiry blocks new bots and tasks
but keeps history"`).

**Consequences for the code.**

- `packages/contracts/src/entitlement/entitlement.ts` already models this shape:
  `PLAN_CATALOG.free.botLimit = 2`, and `canCreateBot`/`canStartTask` gate on
  expiry and allowance. No contract change is needed (the contract is frozen).
- **Gap (S2, `apps/api`):** there is no trial → free transition. `effectiveStatus()`
  in `apps/api/src/domain/entitlement.ts` reports `expired` after
  `trialEndsAt`, which blocks *new* bots and *new* tasks but never rewrites the
  stored plan to `free`. So the UI will show "expired", not "Free", and an expired
  account is blocked beyond the 2-bot allowance. Implement the downgrade as a
  time-derived status (do not mutate rows in a cron): expired trial ⇒ plan `free`,
  status `active`.
- **Gap (desktop/runtime, S3 + S4/S7):** "read-only bot" is not implemented. The
  runtime blocks a task when the entitlement is expired, but there is no per-bot
  `read_only` flag and no "over the limit" selection rule (which 2 of N bots stay
  writable is undefined). Until it exists, treat every bot as blocked after expiry
  and rely on history being readable.
- Deletion must stay available to an expired account, otherwise a user cannot get
  back under the limit. That is a product rule worth a test.

---

## 2. Currency is INR and the payment provider is Razorpay

**Context.** The PRD prints prices (`299 / month`, `2599 / year`) without a
currency and without a currency-specific gateway. `packages/contracts` already
commits to `Currency = 'INR'` and to those amounts, so the decision was pending
rather than open.

**Decision.** Prices are in Indian rupees: ₹299 per month, ₹2,599 per year.
Payments, subscriptions, the billing portal and webhooks go through Razorpay.
Razorpay's hosted checkout means the API never sees card data, which keeps it out
of PCI scope.

**Consequences for the code.**

- The contract needed no change: `PLAN_CATALOG` already carries
  `{ amount: 299, currency: 'INR', period: 'month' }` and the yearly equivalent.
- **Gap (S1, `apps/web`):** `apps/web/scripts/generate-pricing.ts` hard-codes
  `currency: 'USD'` for every generated plan, and
  `apps/web/src/content/plans.ts` formats with `Intl.NumberFormat('en-US', {
  currency: 'USD' })`. The site therefore renders `$299` for a plan the API
  prices in rupees. Fix: emit the currency in the generator (or read it from the
  contract catalog) and format with `en-IN` / `INR`. Tracked here so it is not
  mistaken for a copy tweak.
- **Gap (S2, `apps/api`):** `apps/api/src/adapters/payment/index.ts` accepts only
  `provider: 'fake'` and throws on anything else at boot. A real Razorpay adapter
  (`createPaymentProvider` case `razorpay`) implementing
  `PaymentProviderPort` — checkout sessions, portal sessions, and
  `billing-webhook` signature verification — does not exist yet. Until it lands,
  `H1BOT_PAYMENT_PROVIDER` must stay `fake`; the Razorpay keys are provisioned but
  unused. The webhook route and the domain billing transitions
  (`apps/api/src/domain/billing.ts`) are provider-agnostic, so the adapter is
  additive.
- Razorpay subscription ids replace the generic `provider_subscription_id`; the
  webhook must map `subscription.activated|charged|halted|cancelled` onto the
  existing `BillingEvent` cases. Keep every amount in paise (integer) at the
  boundary and convert only for display.

---

## 3. One VPS running Docker Compose

**Context.** The control plane is small (accounts, devices, entitlements, billing
webhooks, download links) and the desktop app does all the heavy work. The
release workflow already assumes an rsync target for the installers
(`H1BOT_DOWNLOAD_HOST` / `H1BOT_DOWNLOAD_SSH_KEY`), so the product already expects
one long-lived host rather than a serverless platform.

**Decision.** One Linux VPS (Ubuntu LTS, ≥4 GB RAM) runs Docker Compose with:

| Service | Image / build | Role |
|---|---|---|
| `caddy` | `caddy:2-alpine` | TLS termination (automatic Let's Encrypt), `/api/*` → API, everything else → web |
| `api` | `deploy/api.Dockerfile` (Bun 1.4.4) | control-plane API on `:8787`, not published to the host |
| `web` | `deploy/web.Dockerfile` (Bun build, Caddy file server) | the static Vite build of `apps/web` on `:8080` |
| `postgres` | `postgres:17-alpine` | control-plane database, named volume, no published port |
| `migrate` | `deploy/api.Dockerfile` (tools profile) | one-shot forward-only migrations |

**Why not the alternatives.** A managed Postgres (Neon) and a static host
(Cloudflare Pages) add two vendors and two more secret stores for a workload that
fits in 4 GB; Fly.io machines add per-request cold starts to a control plane the
desktop app polls. Revisit this when the API needs more than one region or when
someone other than the release owner has to operate it.

**Consequences.**

- Postgres is a container with a volume, so **backups are our job**:
  `deploy/backup.sh` runs `pg_dump` in the custom format and prunes by age. Put it
  on a systemd timer or cron, and copy the dumps off the box — a volume on the
  same disk is not a backup.
- The API binds `0.0.0.0:8787` inside the Compose network only. Caddy is the sole
  published surface (`80`, `443`).
- `H1BOT_TRUSTED_PROXY_HOPS=1`, because exactly one proxy (Caddy) sits in front of
  the API. Setting it to `0` silently collapses per-IP rate limiting to the
  proxy's address; setting it higher lets a caller spoof `X-Forwarded-For`.
- Downloads (`H1BOT_DOWNLOAD_BASE_URL`) may stay on the existing rsync host or be
  served by this box; the API only signs URLs and never streams the binaries.
- TLS, the compose topology and the env list are in `deploy/README.md`. Nothing in
  `deploy/` contains a real secret; `deploy/.env` is git-ignored.

---

## Open questions this does not answer

Recorded so they are not mistaken for decided:

- Which files the installer serves and from where (`updates.h1bot.app` vs the VPS)
  — S9's release workflow sets the feed URL; hosting it here is not decided.
- Whether the Free plan is available before the trial (currently: no — sign-up
  always starts a trial).
- Refund/grace period on a failed renewal (Razorpay `halted` handling).

---

# L1 session notes (leftovers, 2026-11-07)

The three questions above are answered by the ADRs in this file. L1 answered them independently on the same day; its answers to questions 2 (currency and payment provider) and 3 (hosting) were written before those ADRs landed and are superseded by them. What follows is the part that was not already recorded: the desktop-side rule for the Free fallback, and the pre-existing decision log.

## Trial to Free in the desktop

1. **After the trial: drop to Free (2 bots).** When the plan ends (trial expiry, cancellation or paid-term lapse) the account falls back to the Free allowance of 2 bots. Beyond that limit, additional bots become read-only: history and existing work stay visible, but new tasks cannot be started on them. New bots and new tasks are blocked until the allowance grows. The desktop derives the usable set from `entitlement.botLimit` plus each bot's creation time, so no contract change is needed. History is never deleted.

## Previous decisions

### Wave 1 (S0)
- After vendoring, drop all upstream cloud console, enterprise, Slack, Salesforce, SST and marketing-web packages; keep the agent core, SDK, plugin API, desktop and UI packages. Full keep/drop table in `docs/VENDORING.md`.
- Phone-home is off by default: model catalog served from the bundled snapshot; plugin update checks, desktop auto-updater, the Console provider, UI provider-icon fetch, and the project avatar all disabled; Sentry initializes only with `VITE_SENTRY_DSN`.
- `packages/contracts` and `packages/design-tokens` are frozen for wave 1; changes go through `docs/CONTRACT-REQUESTS.md`.

### Harness adaptation (HX1–HX16), 2026-11-11

#### (HX1) A pending approval holds no promise, socket or thread
- **Where it lands:** `packages/contracts/src/ports/policy.ts` (`PolicyPort.evaluate` returns an `allow`/`ask`/`block` value); `packages/contracts/src/ports/approval.ts` (`ApprovalPort` is persistence only: create/get/list/resolve/expire/escalate, none wait); `packages/runtime/src/approvals` + migration `0005`; `packages/runtime/src/runtime.ts`.
- **Rule:** when policy returns Ask, the harness step ends with a paused outcome, the runner persists the wait and returns `waiting_approval`. The harness run and its sockets are stopped. On a decision a fresh step consumes a single-use `ScopedApprovalToken` (run, step, tool, args hash, expiry, approver, HMAC signature) and executes the approved call. Expired or mismatched tokens are rejected.
- **Why:** a ten-hour idle bot must not depend on a process staying alive. A live promise costs memory and a socket, and loses the decision on restart.
- **Consequences:** approvals are idempotent by `(task, idempotency_key)`; a crash between decision and execution is absorbed by the step/tool idempotency ledger; OpenCode's interactive prompts stay disabled and the vendored `execute.before` plugin hook routes every call through the policy (`docs/VENDORING.md` §9).

#### (HX2) Policy is data, not prompt text
- **Where it lands:** `packages/safety/src/permissions/risk-tiers.ts` (editable tier data) and `packages/safety/src/permissions/tiered-policy.ts` (evaluator). Every decision is appended to `policy_decisions` and emitted as `policy.decision`.
- **Why:** a model that can talk itself past a rule is not a policy. Commands and URLs are parsed (argv, URL host/path), never string-matched, so chaining, metacharacters, symlinks, traversal, env tricks and Windows case/long-path tricks fail closed.

#### (HX3) Pre-flight approvals are one bundle, not one interruption per step
- **Where it lands:** `PolicyPort.dryRun`; the runtime's pre-flight bundle at task start (`bundle_id` in migration `0005`); one notification per bundle.
- **Why:** the human checks in once. Asking at hour 5 is acceptable only when unavoidable; ten separate interruptions across ten hours is a product failure.
