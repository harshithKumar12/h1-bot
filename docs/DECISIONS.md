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
