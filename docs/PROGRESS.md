# H1BOT Progress

Each session edits only its own row and its own notes block. Status: not started, in progress, blocked, done.

| Session | Area | Wave | Branch | Status | Last update | Notes |
|---|---|---|---|---|---|---|
| S0 | Vendor OpenCode, rename, docs, contracts | 0 | s0-foundation | done | 2026-11-03 | Vendored `opencode@ce8ca308`, renamed to `@h1bot/*`, phone-home off; contracts and tokens frozen; wave 1 unblocked |
| S1 | Website | 1 | s1-web | in review | 2026-11-04 | `apps/web` React 19 + Vite; W1–W4, W6, W8 ticked; W5/W7 wait on the real API (see below); 87 tests, build 86.9 kB JS / 7.2 kB CSS gzip |
| S2 | Control-plane API | 1 | s2-api | done | 2026-11-04 | A1–A9 on Postgres with forward-only migrations; one-time pairing codes (hashed, single-use, rate-limited, transactional with device creation); account profile, checkout and billing-portal sessions; trusted-proxy-aware per-IP limits; 110 tests including real SQL on embedded Postgres |
| S3 | Desktop UI and animation | 1 | s3-desktop-v2, s3-voice | in review | 2026-11-15 | Calm three-pane renderer per `docs/design-desktop.md`: bots rail, thread with task strip, Bot tools pane; live-only boot with a blocking service-error page; neutral model settings; D15 push-to-talk voice input added on `s3-voice`; 300 desktop + 146 server tests green, including a scripted end-to-end voice test with no microphone; screenshots in `docs/qa/screens/desktop-v2`; PR open, not merged |
| S7 | Local server, integration, observability | 2 | s7-integration | in review | 2026-11-05 | Loopback HTTP/SSE server, single-instance lock, cached entitlement + A7 gates, approvals, diagnostics and a real desktop bridge; 55 server + 88 desktop tests green; PR open; H7 waits on a real-model smoke run, D11/G1/G2/D13 on S9/real-app smoke |
| S7b | Automation wiring | 2 | s7b-wiring | in review | 2026-11-06 | `packages/automation` wired into the loopback server behind the entitlement gate; routines flow into bootstrap and the live panel; one redactor; real-model resume smoke passed and H7 ticked; PR open, not merged |
| S8 | Automation, MCP, templates, triggers | 2 | s8-automation | in review | 2026-11-05 | X1–X3 and X5–X10 complete; X4/M1–M3/P16 in progress and unticked (see notes); 269 tests green; PR open, not merged |
| S9 | Packaging, installers, auth deep link | 2 | s9-release | in review | 2026-11-05 | Windows NSIS + macOS universal DMG with signing/notarization hooks, native window motion, `h1bot://` hand-off, updater channels, release CI and download manifest; 125 desktop tests green; D11 unticked pending the end-to-end browser-to-app test; installers not built locally (no certs/Electron binary) — see notes |
| S10 | QA, security review, release candidate | 3 | s10-7-installed-evidence | blocked | 2026-11-16 | Run 7 installed `main` `53434de`: **FAILED / BLOCKED**, not release acceptance. D1/account/fixture-memory subchecks pass; saved-model 429 becomes Done with zero tools and bogus learned memory; UI memory export fails. Controlled journey/D2, browser-ON, genuine voice and global memory-OFF blocked. Q8/D11/FB7/FB8/FB10 unticked; [report](release/ACCEPTANCE.md#run-7--2026-11-16), [56 screenshots and receipts](qa/screens/installed-6/README.md). Docs/evidence-only review, no product fixes |
| L2 | Leftovers: automation persistence, event triggers, Razorpay, trial→Free | 2 | l2-leftovers | in review | 2026-11-07 | Added automation SQLite persistence + template CRUD, runtime-event forwarding with loop protection, Razorpay payment adapter, and lapsed-trial→Free with read-only extra bots; four contract requests/DECISIONS filed; root tests/typecheck pass; PR open, not merged |
| L1 | Leftovers: re-verify W5/W7/D11/D13/G1/G2; DECISIONS (1) trial→Free/limited read-only; cancel-and-change plan page via POST /billing/portal-sessions; screenshots | 3 | l1-leftovers | in review | 2026-11-07 | W5/W7/D13/G1/G2 ticked after the real-API/runtime run (48/48 checks); D11 stays partial (packaged `h1bot://` needs signed installers). 45 screenshots in `docs/qa/screens`. See notes below. |
| L6 | Runtime routes + bridge clients | 4 | l6-runtime-routes | in review | 2026-11-09 | Checkpoint list/diff/confirmed revert, bounded workspace tree, MCP server list and pairing status routes; bridge methods for checkpoints, workspace, MCP, triggers/workflows and pairing; R12 lease flake fixed at its race; 77 server + 149 desktop + 51 runtime tests green |
| L4 | Packaged local runtime and installer acceptance | 3 | l4-release | in review | 2026-11-09 | NSIS `.exe` built and installed; the sidecar serves the real UI and token-gated API, no mock fallback; K6/Q8 stay unticked pending a live control plane — see notes |
| L7 | Device pairing end to end | 4 | l7-pairing | in review | 2026-11-10 | Website mints, the app redeems: `POST /device/pair` issues an HMAC device credential, the runtime keeps it in the OS credential store only, entitlement loads after pairing, non-secret settings persist in SQLite; installer built/installed and a 25-step packaged journey passes against a live control plane; 99 server + 122 api + 203 desktop tests green. Renderer screens and D11/Q8 stay unticked — see notes |
| L9 | S10 run-3 fixes: model settings, one generic provider, relaunch, typed pairing codes, re-pairing, icon | 5 | l9-model-settings-pairing | in review | 2026-11-12 | Settings endpoint/model in runtime SQLite + key in the OS credential store with a real test connection; DeepSeek-only registry replaced by `openai-compatible` built from Settings (no model yet = "Set up a model", task not started); relaunch opens the workspace from a valid credential; typed code goes through redeem with clear wrong/used/expired messages; re-pairing replaces instead of 409; new app icon regenerated to `.ico`/`.icns`/tray. Installed run 3: items 1-6 PASS (`docs/qa/screens/installed-3/`); the end-to-end task is blocked by the known L10 `sandbox_unavailable` bug on `main`, so Q8 stays unticked |
| C0 | Contracts: feedback/waitlist OpenAPI, approval-link relay, six ports, feature flags, migration ledger | 5 | c0-contracts | in review | 2026-11-15 | Contract-only: OpenAPI for `POST /feedback`/`POST /waitlist` and the four approval-link routes, `ApprovalLinkRelayPort` + six new ports with in-memory doubles, nine flags (all off), and `docs/MIGRATIONS.md` reservations (api `004` F1, `005` A1; runtime `0010` R1, `0011` M1, `0012` P1). OpenAPI line 375 is now double-quoted so strict YAML parses and the OpenAPI assertions run. `CHECKLIST.md` gains an appended `## Feature build (FB1–FB9)` section (FB1–FB11, all unticked, flags off). Gates PASS: lint, typecheck, test (83 pass / 0 fail), build. No SQL files, no wiring — see notes |
| S11 | Per-bot memory (M1/FB8) | 5 | s11-memory | in review | 2026-11-15 | Opt-in per-bot memory in SQLite: `0011_memory` (table + external-content FTS5 + sync triggers), `MemoryService` (summaries/facts/learned workflows, byte budgets, redaction through S6), one context call site, capture on `done`, `/api/memory` routes, and the desktop **Memory** work-panel tab (list/search/edit/delete/forget-all/export/workflow confirm-dismiss) behind the flag. Redaction proved against the stored row, FTS and export. Gates PASS: runtime 140, runtime-server 131, desktop 287, root check + build — see notes |
| FB7 | Browser control and live view (browser half of X4) | 5 | fb7-browser | in review | 2026-11-15 | One isolated Chromium profile and process per bot over CDP; one fixed snapshot script and ref-addressed actions (no caller JavaScript); action-aware tiers through the permission engine with a hard host boundary; human take-over lease (agent actions 409); SSE live frames in the Browser tab. Behind `browser-driver`, off by default. Gates PASS: root `bun run check` and `bun run build` (exit 0, 12/12 packages); automation 328/1 skip, runtime-server 130/1 skip, desktop 279/279; opt-in real-Chromium e2e 1 pass and the secret-leak run 1 pass; four screenshots in `docs/qa/screens/browser/`. No SQL, no migration number. X4 stays unticked (computer use not built) — see notes |

## Notes per session
### S0
- Vendored `anomalyco/opencode@ce8ca3084eacc6b11eac950cf0002a77a547abae` (`dev`) into
  `packages/opencode-core/` as a self-contained bun workspace. 24 packages kept; the
  full keep/drop table is `docs/VENDORING.md` §2.
- Renamed with `scripts/rename-to-h1bot.cjs`: `@h1bot/*` package names and scopes,
  `.h1bot` config dirs, `H1BOT_` env prefixes, `h1bot` binary/display strings, desktop
  app id. 36 manifests at `0.0.0`; both lockfiles regenerated. Upstream attribution,
  the published `@opencode/pty-*` platform binaries and
  `@brendonovich/vite-plugin-opencode` keep their real names (`VENDORING.md` §3).
- Phone-home is off by default: model catalog served from the bundled snapshot (P1),
  plugin update checks (P2), desktop auto-updater (P3), the upstream Console provider
  (P4), UI provider-icon fetch (P5), two remote notification favicons (P6/P7), the
  hard-coded project avatar (P8). Sentry only initialises with `VITE_SENTRY_DSN`. No
  share or telemetry client remains. Each opt-in env var is listed in `VENDORING.md` §4.
- Fixed what only breaks on Windows or after the trim: 13 git symlinks (materialised as
  unresolvable junctions), the `@h1bot/ai` `exports` path keys, the
  `@brendonovich/vite-plugin-h1bot` import in the desktop's Vite config, the missing
  `install` file the desktop imports as raw text, and the desktop build's upstream CLI
  download (P9/P10). All explained in `VENDORING.md` §3–§4.
- S0d: restored the PTY wrapper's published package and executable names. The renamer
  now leaves `process-daemon/npm/index.js` and `script/npm-packages.mjs` verbatim
  (`SKIP_TEXT`) and transforms manifest `bin` keys, so a clean clone + `bun install`
  resolves an existing binary with no local junction (`VENDORING.md` §3, §8).
- Verified: vendored `typecheck:tsc` **20/20 tasks**; `@h1bot/core` builds (12.9 MB
  `dist`, exit 0) when it is the only task; `@h1bot/desktop` writes `out/main` (649
  files, 2.6 MB) and `out/preload`. Not verified on this box: the whole-workspace
  `bun turbo build` and the desktop *renderer*. Both die from the 7.8 GB machine's
  commit limit (`VirtualAlloc … errno=1455`, `memory allocation of 1096704 bytes
  failed`), the first on `core`, the second in lightningcss/rolldown. The same
  renderer bundles fine as `@h1bot/app` in the same run. Recorded in `VENDORING.md`
  §8, not papered over. Root `bun run check` is green (31 tests: contracts 17,
  design-tokens 4, 10 smoke).
- Frozen for wave 1: `packages/contracts` (5 ports, event envelope, task-state table,
  error classes, entitlement, OpenAPI for all 9 API endpoints, SQLite/Postgres table
  names, 5 in-memory mocks) and `packages/design-tokens`. Read-only from now on; send
  changes through `docs/CONTRACT-REQUESTS.md`.
- Wave 1 starts from `main` (fast-forwarded to `s0-foundation`), one worktree and one
  branch per session (`OWNERSHIP.md`). Pricing authority is the PRD (10-day trial,
  Free 2 bots, Monthly 299/10, Yearly 2599/50); `docs/design.md`'s older "7 days /
  10 bots" copy is S1's to reconcile.
### S1
- The site lives in `apps/web` (the design doc's `packages/web` path predates this
  repo's layout). React 19 + Vite 8 + TypeScript strict, plain CSS with the frozen
  `packages/design-tokens` variables, hash routing, self-hosted Manrope latin variable
  WOFF2 with `font-display: swap`. No CSS framework or CSS-in-JS.
- **Pricing** is generated from `docs/PRD.md` § Plans (Free 0/2 bots, Monthly 299/10,
  Yearly 2599/50, 10-day trial) at build time because `docs/PRICING_INPUTS.md` does not
  exist in the repo. The design doc's older "7 days / 10 bots" copy is reconciled to the
  PRD; the PRD leaves the trial bot allowance open, so the copy never claims one. The
  Yearly notes string is copied verbatim from the PRD ("Enterprise, automation
  manager").
- **API** is a typed client generated at build time from
  `packages/contracts/openapi/api.yaml` (13 operations, 16 schemas, after S0c added
  pairing codes, the account profile and checkout sessions). Until S2 lands, the
  client talks to an in-memory mock control plane in `src/api/client.ts`; no mock lives
  outside that file. Session tokens are kept in `sessionStorage` only; the site never
  reads, writes or logs a model API key (`SecretsPort` only, and it is not called here).
- **Device pairing (W7)**: the signed-in page mints a single-use code with
  `POST /devices/pairing-codes` and shows it with its expiry; the desktop redeems it with
  `POST /device/pair`. A `#/device/:code` deep link still redeems the supplied code.
  The mock mints codes too, so an invented code is rejected instead of being accepted by
  its shape. W7 stays unticked: the real endpoint is S2's, and the browser → desktop half
  is only proven by the Q7 end-to-end journey.
- **Billing (W5)**: the paid plan buttons start a hosted checkout with
  `POST /billing/checkout-sessions`; the mock mints a placeholder URL and the page says
  so rather than navigating to a fake host, and with a real API it redirects. The Free
  card stays disabled because the contract has no downgrade operation. W5 stays unticked
  for the same two reasons as W7: the endpoint is not implemented yet (S2), so billing and
  the profile edit cannot be verified end to end until Q7.
- **Account profile**: `GET /account` / `PATCH /account` back an editable Profile panel
  on `/account`; name and email are validated, and an `ApiError` is shown verbatim.
- **Toolchain**: `bun run test` and `bun run lint` go through `scripts/test.ts` and
  `scripts/lint.ts`. Both spawn the real command and forward stderr to stdout, because
  bun writes its test summary to stderr and Windows PowerShell 5.1 treats a native
  command's stderr as a failure — a green run reported exit 1 while `bun test` itself
  exited 0 under bash, cmd and three repeat runs (no unhandled rejection, leaked handle
  or preload error). A deliberately failing test still exits 1. `oxlint` was never
  missing; it is a root devDependency, and the three real findings it reported are fixed.
- **Downloads** resolve from `GET /downloads`; the mock returns `{}`, so the `.dmg`/`.exe`
  buttons render disabled with an honest "not available yet" note instead of pointing at
  a fabricated release URL. OS detection still selects and labels the right card.
- **Design and accessibility**: one `h1` and header/nav/main/footer landmarks per page,
  visible keyboard focus, `prefers-reduced-motion` honoured, a `backdrop-filter`
  fallback, and a hero scrim above the flutes so body-size copy on the bright sky is not
  placed straight on it (`design.md` §3–§4). Hero fits one screen: CTA bottom at 736 px
  of 900 at 1440×900 and 662 px of 800 at 1024×800; no horizontal scroll at
  1440/1024/768/390. `scripts/screenshots.ts` serves the build, captures those widths
  plus pricing/download, and fails on scroll, a missing `h1`, or a below-fold hero CTA.
- **Budgets**: 86.9 kB gzip JS and 7.2 kB gzip CSS, inside the 150 kB / 30 kB limits.
- **Verified**: `bun run test` 87 tests / 276 assertions / 0 failures in 7 files, including
  a `no-task-execution` suite that pins the site to the contract paths, keeps `fetch`
  inside `src/api/client.ts`, and proves nothing executes a task. `bun run lint` (oxlint
  with `--deny-warnings`), `bun run build` and `bun run screenshots` all exit 0. Tests are
  excluded from `tsconfig.json`, so they are not typechecked.
### S2
- Implemented the frozen OpenAPI in `apps/api` with no HTTP framework: routes are
  thin handlers over `createApi({ store, payment, config })`, so the whole surface
  is tested in-process (`api.handle(new Request(...))`) without a socket.
- A1/A4 accounts and sessions: scrypt password hashes (Node built-in), HMAC-signed
  access tokens bound to a session row, opaque refresh tokens stored as SHA-256
  hashes only. Signup starts the 10-day trial in the same transaction. Login
  spends comparable time on unknown emails. Logout revokes exactly one session;
  the old access token immediately returns 401.
- A2 devices: bearer + short-lived, account-bound pairing code → device row;
  list returns active devices only; revoke is 404 for another account or an
  already-revoked device; plan device limit and duplicate names are 409.
- A3/A6 entitlements: limits and feature flags are derived from
  `PLAN_CATALOG` at read time (trial 10 days / Free 2, Monthly 299 / 10,
  Yearly 2599 / 50) so they cannot drift from the contract. Billing events
  activate/renew/cancel/expire; `botsUsed` is the stored mirror (see questions).
- A7 expiry is computed from the clock on every read (`effectiveStatus`), so a
  lapsed trial or period reports `expired` with no cron job. The server keeps all
  rows and the endpoint keeps returning `200`; `canCreateBot`/`canStartTask`
  from the contract block new work. The API has no bots/tasks endpoints (not in
  the contract), so S4/S7 apply those helpers locally with the returned
  entitlement; tests cover both paths.
- A5 billing: `PaymentProviderPort` (`verifySignature` + `parseEvent`) with a
  registry in `adapters/payment`; the shipped adapter is `FakePaymentProvider`
  (HMAC-SHA256 over the raw body). Signature is checked before parsing; provider
  must match the adapter; the event id is claimed in `webhook_events` in the same
  transaction that applies the change, so replays are no-ops and a failed apply
  is retryable. Lifecycle events that arrive before activation are accepted as
  no-ops; `payment.failed` is recorded without revoking access.
- A8 schema/migrations: `001_init.sql` creates `accounts`, `sessions`, `devices`,
  `entitlements`, `subscriptions`, `webhook_events` with FKs, checks and indexes.
  The runner records `(id, checksum, applied_at)`, applies each file in its own
  transaction, and refuses edited, deleted or back-filled files. `bun run migrate`.
- A9 downloads: signed, expiring URLs for `.exe`/`.dmg` built from
  `H1BOT_DOWNLOAD_*` config; `verifyDownloadSignature` is exported for the file
  host. No provider or artifact is hardcoded.
- Tests: 57 pass + 1 opt-in skip (A1–A9, HTTP surface, tokens, passwords,
  migrations). `test/postgres-store.test.ts` runs the real migration SQL and the
  whole shared store suite against embedded Postgres (PGlite) in CI. The same
  suite runs against a live server with `H1BOT_TEST_DATABASE_URL`.
- Two contract requests filed: `sessions` in `POSTGRES_TABLES` (logout must
  revoke one session) and `pairingCode`/`pairingCodeExpiresAt` on `AuthSession`
  (the contract has no endpoint that mints the `PairRequest.code`).
- Assumptions/questions for S0/S1/S4/S7: (1) bots are local-only, so `botsUsed`
  reports the stored mirror (0) until a reporting path exists; (2) trial expiry
  reports `plan: trial`, `status: expired` and does not silently fall back to
  Free — PRD still lists Free as an open post-trial question; (3) trial bot limit
  follows `PLAN_CATALOG` (2), not design.md's older "10 bots" copy; (4) email
  verification is not in the contract, so signup activates immediately;
  (5) refresh tokens are minted but no refresh endpoint exists in the contract.
- Verified: `bun run typecheck`, `bun run lint`, `bun test` green in
  `apps/api`. Postgres was not available as a server on this machine; the
  embedded-Postgres run is the substitute, and `H1BOT_TEST_DATABASE_URL` is the
  hook for Q6.
- Rebased onto the S0c contract commits (`b0a3069`, `880fa32`) and implemented the
  two operations they added:
  - `POST /billing/checkout-sessions` (201 `{ url, expiresAt }`). The URL is minted
    by the payment-provider adapter through a new
    `PaymentProviderPort.createCheckoutSession({ accountId, email, plan })`; the
    fake adapter returns `https://billing.h1bot.local/checkout/<plan>?session=<id>`
    and an expiry from `H1BOT_CHECKOUT_TTL_SECONDS` (default 30 min). Only
    `monthly` and `yearly` are sold (`400 invalid_plan` otherwise). Nothing is
    written locally: the plan is applied by the activation webhook, so an
    abandoned checkout leaves no row and a trial converts once. Tests assert the
    adapter receives account/email/plan and that the entitlement is unchanged
    afterwards.
  - `GET /account` and `PATCH /account`. PATCH is partial: omitted fields keep
    their value, `name` is trimmed (max 120), `email` is normalised and must be
    unique. The contract lists `400`, not `409`, for this operation, so a taken
    email is `400 email_taken` (noted for S1). Sign-up has no name field, so
    `accounts.name` starts empty; `PATCH` fills it.
- Schema: new forward-only `002_account_profile_name.sql`
  (`ALTER TABLE accounts ADD COLUMN name text NOT NULL DEFAULT ''`) — no table
  renames, no back-fill. `001_init.sql` is untouched, so its checksum still
  matches; the PGlite suite applies both files.
- The `sessions` table and the pairing-code request both landed in `b0a3069`
  (`POSTGRES_TABLES` updated; pairing became `POST /devices/pairing-codes`).
  `apps/api` still returns `pairingCode` / `pairingCodeExpiresAt` on
  signup/login and does **not** serve `/devices/pairing-codes` yet: single-use
  redemption needs a code column or table, which is the next S2 item. Tracked in
  `docs/CONTRACT-REQUESTS.md`; no checklist item covers it.
- Tests: 73 pass + 1 opt-in skip across 13 files. New `test/account.test.ts` (9
  cases) and `test/checkout.test.ts` (7 cases); the shared store suite now also
  covers `updateAccountProfile` on both adapters, including the duplicate-email
  and missing-account errors.
- Verified after the rebase: `bun run typecheck`, `bun run lint`, `bun test`
  green in `apps/api` (73 pass, 1 skip, 0 fail). No checklist item was ticked:
  the contract additions have no checklist entry, and A7 stays `[S2, S7]`.
- Pairing flow replaced (same day, follow-up commit). Signup/login no longer
  return `pairingCode` / `pairingCodeExpiresAt`; pairing is the contract operation
  `POST /devices/pairing-codes` (auth, 201 `{ code, expiresAt }`):
  - Code: 10 chars from `ABCDEFGHJKMNPQRSTVWXYZ23456789` (~49 bits), generated by
    `crypto.randomInt`; TTL `H1BOT_PAIRING_CODE_TTL_SECONDS` (default 600).
  - At rest: HMAC-SHA256 of the normalised code keyed by the new
    `H1BOT_PAIRING_SECRET` (required in production). New forward-only
    `003_pairing_codes.sql` stores account, `code_hash`, created/expires/used;
    the table name is filed for `POSTGRES_TABLES` in `docs/CONTRACT-REQUESTS.md`.
  - Single use: `POST /device/pair` redeems with one conditional
    `UPDATE ... WHERE used_at IS NULL AND expires_at > now`, so two parallel
    redemptions cannot both win (covered against PGlite as well as the memory
    store). Minting a new code marks the account's older unused codes used.
  - Errors: missing, wrong, expired, used and other-account codes all return the
    same `400 pairing_code_invalid` with one message, and the code never appears
    in a body or in the reported errors.
  - Rate limits (process-local fixed windows, `src/http/rate-limit.ts`): 5
    creations / 10 min per account, 10 failed redemptions / 1 min per IP, 429 with
    `Retry-After`; a success clears the IP window.
  - Client address: the per-IP bucket uses the socket peer address by default, so
    a direct caller cannot pick a bucket with `X-Forwarded-For`. Deployments
    behind a proxy set `H1BOT_TRUSTED_PROXY_HOPS` (default `0` = ignore the
    header); with `N` hops the resolver reads the `N`-th entry from the right.
  - Transactions: redemption, the device-limit / duplicate-name checks and the
    insert run in one transaction, so a conflict rolls the consumption back and
    the same code still works after the user frees a slot or renames the
    computer. `MemoryStore` snapshots and restores its maps on error so tests see
    the same rule; PGlite proves the rollback against real SQL.
  - Assumption: counters are per process, so N API instances mean N × the limit.
    Moving them to Postgres needs another table (not in the contract); recorded
    in the API README.
- Tests: 92 pass + 1 opt-in skip across 14 files. New `test/pairing.test.ts`
  covers generator/hash properties, TTL + env override, invalidation by a newer
  code, expiry boundary, single use, replay, concurrent redemption (exactly one
  wins), indistinguishable failures, both rate limits (including per-IP via two
  accounts and window rollover), hash-only storage, and no code in error bodies
  or reported errors. `device.test.ts` now mints a code per pairing;
  `auth.test.ts` asserts signup/login carry only the four session fields.
- Checklist: still **A1–A6, A8, A9**; nothing new ticked (no checklist entry
  covers the pairing flow) and A7 stays `[S2, S7]`.
- Rebased onto `4cf262e` (contracts landed S2's open requests: `pairing_codes` in
  `POSTGRES_TABLES`, `429`/`TooManyRequests` on both pairing operations, and
  `POST /billing/portal-sessions` with `PortalSession`).
- Trusted proxies (`H1BOT_TRUSTED_PROXY_HOPS`, default `0`): `src/http/client-ip.ts`
  derives the caller from `X-Forwarded-For` only as far as the deployment says.
  With `N` trusted hops the caller is the `N`-th entry from the right (proxies
  append what they saw, so anything further left is caller-controlled); a chain
  shorter than `N` falls back to the socket peer. `ApiDeps` now takes
  `peerAddress` (wired to `Bun.serve`'s `requestIP`) and only overrides
  `clientIp` when a test needs a fixed address. Tests cover the resolver, a
  spoofed header being ignored at `0` hops, and one proxy appending the real
  address over the caller's fabricated prefix.
- Pairing is transactional: `POST /device/pair` consumes the code, checks the
  plan limit and duplicate name, and inserts the device in one
  `store.transaction`. A `409` rolls the consumption back (`MemoryStore` now
  snapshots every map and restores on error; PGlite has a real rollback test), so
  a device-limit or duplicate-name conflict no longer burns the code. Invalid
  codes still cost a failed-redemption token.
- `POST /billing/portal-sessions` (bearer, 201 `{ url, expiresAt }`) goes through
  `PaymentProviderPort.createPortalSession({ accountId, email })`. The fake
  adapter returns `H1BOT_CHECKOUT_BASE_URL/portal/<account id>?session=<id>` with
  the checkout TTL; nothing is written locally, so plan changes still arrive only
  through the billing webhook.
- No new migration. `test/migrations.test.ts` now checks every migration file for
  the contract tables (they are split across `001`–`003`), so the contract's
  `pairing_codes` addition is covered.
- Tests: 110 pass + 1 opt-in skip across 15 files (`client-ip.test.ts` is new;
  checkout/portal, pairing/spoofing, device-conflict and store-rollback cases
  added). `bun run typecheck`, `bun run lint`, `bun test` green in `apps/api`.
- Checklist: still **A1–A6, A8, A9**; A7 stays `[S2, S7]`. The portal endpoint has
  no checklist entry of its own.
### S3
- Renderer lives in `apps/desktop/src/renderer` (React 19 + Vite); three panes: bots 288px,
  thread, live view/routines. This follows the S3 session brief; `design.md` part B still
  sketches two panes.
- **D11 — UI done, waiting on S9.** Unticked: the real browser → app deep-link hand-off is
  packaging work. All B3 states render from props (`idle`, `waiting_for_browser`,
  `email_unverified`, `pairing`, `success`, `browser_failed`, `timed_out`, `device_limit`,
  `trial_unavailable`, `offline`) plus the device-authorization screen. Pairing codes come
  from `POST /devices/pairing-codes` via `data/pairing-client.ts` (the frozen
  `InMemoryPairing` double until S7); `expiresAt` drives expiry, and a failed request offers
  a retry. `AuthSession` carries no pairing fields and nothing reads them from signup/login;
  the sign-in screen only hands off to the browser or to the device screen.
- **G1, G2 — UI done, waiting on S4 and S7.** Unticked: bots still live in the local mock,
  not durable storage, and tasks run on `InMemoryRuntime`. The create/edit/delete dialogs,
  bot-limit lock, new-task dialog, standing-instructions editor, live todo list and approval
  prompts are all built; S4 provides persistence and S7 provides the real runtime client.
- **D13 — UI done, waiting on S7.** Unticked: banners and locked states render from an
  `Entitlement` prop (trial, trial-ended, free, bot limit, expired plan, expired lease) and
  the dev previews exercise them, but the values are mock/fixture. S7 owns the real cached
  entitlement check.
- Everything reaches the runtime through `RuntimePort` only. Tasks, approvals and secrets
  use the frozen in-memory ports; bots, threads, routines and live steps are explicitly
  mocked in `data/mock-workspace.ts` until S4/S7 land. No SQLite or local server calls.
- Model keys are write-only: entering a key calls `SecretsPort.set`; the UI never reads
  it back, echoes it, or logs it. Tests assert the secret never appears in the DOM.
- Placeholder URLs live only in `apps/desktop/src/renderer/config/links.ts` (website,
  pricing, download, account, computers, pairing). No other renderer module contains an
  `https://` literal, so S7 (with S1/S9) replaces one file.
- Window motion (D5) is in-window CSS only: `WindowShell` toggles `data-motion` and
  `app.css` animates `opacity`/`transform`. The native window is never moved, resized or
  revealed; `apps/desktop/README.md` records what a window-level version would need from
  S9. A dev-only "Motion preview" rail replays open and close; it is `import.meta.env.DEV`
  gated and absent from production builds.
- D9 moves focus to the top bar, bots, thread and side panel (F6 / Shift+F6). Dialogs keep
  an `autoFocus` field when present, otherwise focus the first control, trap Tab and
  restore focus on close.
- Performance choice: only the top bar, bot list, thread and one dialog/palette use
  `backdrop-filter`; the side panel uses a solid tint, keeping four blurred surfaces
  (design B2.5).
- Verified on this machine: `bun run typecheck` (exit 0), `bun run lint` (exit 0),
  `bun run build` (renderer 308.73 kB JS / 41.64 kB CSS), `bun run test`
  **10 files / 69 tests pass**. Vitest runs with `maxWorkers: 2` and a 15 s timeout
  because jsdom environment creation is ~70% of this box's run time; without the cap,
  parallel file workers starve each other into 5 s timeouts.

#### Desktop v2 — calm, minimal renderer (branch `s3-desktop-v2`, 2026-11-08)

- `docs/design-desktop.md` is the new desktop spec: landing palette, flat surfaces,
  hairline borders, one accent (`#0593c6`), one radius scale (4/8/12) and one type scale
  (11/13/15/17/22/28). It supersedes `docs/design.md` Part B (glass) for this app and
  records how the theme differs from the landing page.
- Layout is three panes with one job each: a 264 px bots rail (wordmark, connection dot,
  search, New bot, grouped bots, Plugins, profile/sign-out), the thread (bot header with
  approval chip, task strip with `n of m steps`, approvals, composer) and a 336 px
  `Bot tools` pane (Browser, Terminal, Files, Integrations, Routines). The old `TopBar`
  and its status pills are gone; `F6`/`Shift+F6` now cycle the three panes.
- Every right-pane tab either shows real data or says why it cannot: Terminal renders the
  selected bot's tool events, Files/Integrations explain that the local runtime has no
  tree/server-list route yet, and Routines renders the real routine list or the plan lock.
  Route requests are recorded in `docs/CONTRACT-REQUESTS.md`.
- Boot is live-only (`src/bridge/live.ts`). `main.tsx` no longer falls back to mocks: with
  no injected service or a failing one it blocks on `ServiceErrorPage` with Retry and a
  diagnostics JSON export whose token is redacted. Sample data loads only from
  `?preview=` in dev, via a dynamic import, so production builds do not contain fixtures.
- Model settings are neutral: no provider dropdown, no vendor name, no "recommended"
  model. `DEFAULT_MODEL` is `{ provider: 'openai-compatible', model: '' }` and the UI
  reads `No model configured`. The endpoint base URL and model name persist in renderer
  `localStorage` (`lib/model-config.ts`); the API key still goes through `SecretsPort`
  and is write-only.
- Sign-in is a single centred card with `Sign in with H1bot`, one status line per state
  and recovery links. Clicking it opens the account page in the browser and moves to
  `waiting_for_browser`; the old simulated timer progression is gone.
- Verified on this machine: `bun run lint`, `bun run typecheck`, `bun run test` (roots
  green; desktop **19 files / 153 tests**) and `bun run build` (exit 0).
- Screenshots (Playwright, 1440×900, `?preview=`): `docs/qa/screens/desktop-v2/`
  `signed-out`, `empty-first-run`, `bot-running`, `approval-needed`, `pane-browser`,
  `pane-terminal`, `pane-files`, `pane-integrations`, `pane-routines`, `settings`,
  `service-unreachable`, `expired-plan`.
- Gaps: the stored endpoint config does not yet reach task payloads — `src/bridge/live.ts`
  still sends `DEFAULT_MODEL`, and S3 must not edit the bridge. Browser sessions have no
  renderer route. Device pairing still needs a manual "I approved it" because there is no
  pairing-status read. Recorded in `docs/CONTRACT-REQUESTS.md` and the README.
- Checklist: nothing newly ticked. D11 still waits on S9's end-to-end deep link; G1/G2 and
  D13 still depend on S4/S7 persistence and real-entitlement smoke tests.

#### Voice input (D15) — branch `s3-voice`, 2026-11-15

- **Push-to-talk in the composer, behind two flags.** `H1BOT_TRANSCRIPTION=1` on the
  loopback server and `VITE_H1BOT_TRANSCRIPTION=1` for the renderer. Either one alone is
  inert: without the server flag `GET /api/transcription/status` and
  `POST /api/transcription` answer `404 unknown_route` exactly as before, and without the
  renderer flag `DesktopDeps.voice` is absent, so the composer renders the same DOM as
  before (a test asserts the microphone and the voice lines are missing).
- **The key never reaches the renderer.** `TranscriptionService`
  (`packages/runtime-server/src/transcription.ts`) reads the endpoint and provider from
  the persisted Settings (`modelEndpoint`, `model.provider`) and the key through
  `SecretsPort` (`SECRET_KEYS.modelApiKey(provider)`), then posts multipart audio to
  `<endpoint>/audio/transcriptions` and returns text only. Model `whisper-1`
  (`H1BOT_TRANSCRIPTION_MODEL`), timeout 30 s (`H1BOT_TRANSCRIPTION_TIMEOUT_MS`). Both
  settings are read on every call, so a change takes effect without a restart.
- **Support is proven, not assumed.** The microphone appears only after a real probe: a
  150 ms silent WAV POST. Only HTTP 200 is `ready`; 401/403 → `unauthorized`,
  400/404/405/501 → `unsupported`, anything else or a network/timeout failure →
  `unreachable`. The answer is cached for 10 minutes (`status({ fresh: true })` bypasses
  it) and dropped by `PATCH /api/settings`, so changing the endpoint or key re-probes. Any
  non-`ready` answer shows its reason instead of a microphone.
- **Audio crosses as base64 JSON** (`{ audio, mimeType, language? }`) because the loopback
  client and guard are JSON-only. 512 KB raw cap (413 `audio_too_large`), base64 validated
  before the provider sees it, and the server's existing 8 MB body limit is untouched.
  Provider bodies, the endpoint and the key are never echoed: every failure maps to a
  fixed code and message (`transcription_unauthorized` 502, `transcription_unsupported`
  409, `transcription_rate_limited` 429, `transcription_failed` 502,
  `transcription_unreachable` 502, `transcription_not_configured`/
  `transcription_key_missing` 409, `invalid_audio` 400).
- **The transcript is a draft.** It is appended to the composer text (one space after an
  existing draft), the textarea is focused and nothing is sent — sending stays an explicit
  action. A denied microphone, a missing device, a busy device, an empty transcript and a
  failed request each produce one fixed, actionable line; no device names, stack text or
  provider text. A read-only plan replaces the whole composer with the existing notice, so
  it offers no microphone either.
- **The whole chain is tested without a microphone.** `apps/desktop/test/voice-e2e.test.tsx`
  starts the real loopback server in a child Bun process (the durable runtime loads
  `bun:sqlite` at import, so jsdom cannot host it) and points it at a fake
  OpenAI-compatible endpoint on a second real port. A capture stub hands over a known audio
  buffer; the real `HttpTranscriptionPort`/`LocalApiClient` post it; the composer receives
  `summarise the build log` as a draft and never sends it. The same test asserts the
  endpoint saw both the silent-WAV probe and the recording (its bytes arrive intact) with
  `Bearer <key>`, that every renderer request carried the per-launch token and stayed on
  the loopback URL, and that no renderer request, console line or server log line contains
  the key. Only the device is replaced: the transport, routes, service, provider call and
  draft insertion are the shipped ones. That is why D15 stays ticked.
- **Every probe outcome has its own line.** Composer tests pin `ready` (microphone enabled,
  no warning line) and one test each for `unauthorized`, `unsupported` and `unreachable`
  (no microphone, that state's own actionable line). Server tests pin the cache itself: a
  read at 9 minutes reuses the answer, `?fresh=1` re-probes immediately, a read after 11
  minutes re-probes; and `PATCH /api/settings` drops a cached `unsupported`, so the next
  `GET /api/transcription/status` re-probes and can flip to `ready`.
- **Verified on this machine:** root `bun run lint` (`--deny-warnings`) exit 0; root
  `bun run typecheck` (all 12 workspace packages) exit 0; runtime-server `bun test`
  **146 pass / 0 fail** (126 before + 20 new); desktop `build` (two `tsc` projects +
  `vite build`) exit 0 with renderer 385.61 kB JS / 42.93 kB CSS; desktop `vitest run`
  **37 files / 300 tests pass** (274 before + 26 new). **Not verified:** a real microphone
  against a real transcription provider (this box has neither), so the first live run stays
  unverified; the device is the only replaced piece, and the rest of the chain — capture
  contract, loopback routes, service, provider call, draft insertion — is exercised end to
  end by `voice-e2e.test.tsx`.
- CI on the code head (`0c7863a`): `Desktop checks` PASS (2m 41s) and the PR `checks` job
  PASS. `QA release — macOS DMG` fails in 1 s with "The configuration
  `macos-14-arm64-us-default` is not supported", a runner-label problem in that workflow
  rather than anything in this change.
- `packages/runtime-server` is S7-owned. D15 has to transcribe through the loopback server
  or the key would reach the renderer, so that edit is additive (one module, two routes,
  three config fields, one injection seam in `startLocalServer`) and inert unless
  `H1BOT_TRANSCRIPTION=1`. No contract change was needed: `TranscriptionPort`,
  `TranscriptionRequest`/`TranscriptionResult` and `InMemoryTranscription` already exist.
  No migration: `docs/MIGRATIONS.md` records `TranscriptionPort` as intentionally
  stateless (P1 covers the ports; there is no audio table).

### S4
- Built `packages/runtime` on Bun's built-in `bun:sqlite` (no new runtime dependency;
  a local ambient declaration covers the driver because registry access was offline).
  Every table uses the frozen contract names: `bots`, `tasks`, `steps`,
  `checkpoints`, `events`, `approvals`, `settings`, `migrations`.
- `DurableRuntime` implements the task state machine (R1) with guarded transitions,
  bot CRUD with soft delete (G1/G2/G5), a todo-list driver that keeps adding work
  until the list is done (G10), `runTask`/`runAll` with in-process deduplication and
  `maxConcurrency` (G3/G7), and `getProgress`/`history`/`subscribe` for live and
  stored execution state (G8).
- Durability: a `before` and `after` checkpoint per step with bounded workspace
  snapshots (R2); `recoverInterrupted()` reclaims dead leases and reports resumable
  tasks (R3/R13); retries honour `maxStepAttempts`/`maxAttempts` with backoff (R4);
  step/task deadlines (R5); `cancel`/`pause` (R6); one step row per todo and a
  per-todo idempotency key so a crash cannot repeat committed tool effects (R7/R8);
  `retryable`/`needs_approval`/`fatal` classification with durable approvals (R9);
  `revert` from a checkpoint while no run is active (R10); `host:pid:random`
  leases with heartbeat and dead-PID reclaim (R12/R13).
- `SecretRedactor` pulls values only from `SecretsPort`, keeps them in memory, and
  redacts event payloads, task errors and step errors before persistence. No key is
  written to SQLite or included in diagnostics (P15 input).
- RuntimePort events: `appendEvent(taskId, type, payload)` appends a
  component-owned domain event for automation (S8) without bypassing the runner.
  The runtime owns `id`/`seq`/`ts`, redacts known secrets, persists the row in
  `events` and notifies subscribers only after commit. It rejects unknown tasks
  (`unknown_task`), empty/whitespace types (`invalid_event_type`) and payloads
  that cannot be stored as JSON (`invalid_event_payload`) before writing anything.
- Migrations (`src/migrations.ts`): three forward-only migrations (0001-0002 for
  the runner, 0003 reserves the automation tables the updated `SQLITE_TABLES`
  requires), checksummed prefix validation, `VACUUM INTO` backup before upgrading
  an existing database, an integrity/table/`user_version` `verify()`, and a
  refusal to migrate when the backup is missing or the history is newer/tampered
  (R14).
- Tests: 50 Bun tests in 10 files (`state`, `bots`, `events`, `runner`, `lease`,
  `revert`, `migrations`, `tool`, `crash`, `smoke`). `test/events.test.ts` covers
  `appendEvent` durability, seq continuity across reopen, subscriber delivery,
  unknown-task/type/payload rejection and secret redaction. `test/crash.test.ts`
  spawns a real child process that kills itself with SIGKILL mid-step after
  committing a tool effect; the parent proves resumption from the checkpoint,
  `attempts = 2` on the second step, no replay of the effect, and the first todo
  is not re-run. The `tool` tests cover cached idempotent results,
  deny-without-harness-call, the ask/approve path, and secret redaction of stored
  step errors.
- Verified on this box: `bun run typecheck` clean, `bun x oxlint src test` clean,
  `bun test` 50 pass / 0 fail. Root `bun run check` was not run: the package only
  declares `@h1bot/contracts` and does not touch root config.
- Boundaries for the other sessions: S3 renders progress; S2/S7 compute entitlement
  (`createBot(input, { maxBots })` enforces it); S6 supplies the permission policy
  and workspace sandbox; S7 owns the loopback server and single-instance lock. The
  runtime exposes the hooks those sessions call and never reaches around the ports.
### S5
- `packages/harness-adapter` is the only code that touches the vendored tree. One
  embedded `@h1bot/sdk` host per run (`:memory:` DB), loaded lazily by URL so `tsc`
  never typechecks `packages/opencode-core`. The seam is `CoreHost`/`CoreHostFactory`;
  tests inject a fake, production uses `createEmbeddedCoreHost` (H1).
- Provider path: registry entry + `SecretsPort` lookup (`model.deepseek.apiKey`) →
  JSON config for the core. DeepSeek V4.1 Flash (`deepseek-v4.1-flash`) via the
  OpenAI-compatible endpoint. Reasoning defaults to `medium` (`low/medium/high`) and
  `parallel_tool_calls: false` forces one tool call per model turn. The key exists
  only in the in-memory config and is redacted from every event and error (H2/H3).
- Events: `RunEventMapper` translates step/text/reasoning/tool/retry/execution
  events into the frozen envelope (`step.start`, `agent.message`, `tool.call`,
  `tool.result`, `retry.scheduled`, `error`, `diagnostic`), assigns per-run `seq`
  from 1, keeps payloads JSON-safe and ignores unknown vendor events (H4).
- Permission: a vendored `tool.execute.before` plugin awaits the H1BOT
  `PermissionGate` for every core tool call; `check` → allow/deny, `ask` →
  `requestApproval`, and any error fails closed. Core session rules are allow-all
  because no human is attached to the embedded host — the plugin is the authority.
  `callTool` gates too, memoises by idempotency key, and returns `ok:false` when no
  out-of-band executor is configured (H5; S6 still owns the policy/approval surface).
- `ProviderRegistry` + `defineOpenAICompatibleProvider()` + `registerProvider()` are
  the switch point; unknown providers/models fail closed. `providerOverrides` adds
  per-run reasoning effort, parallel-tool-calls and base URL without touching the
  frozen contracts (H6).
- Tests: 67 unit tests (`bun test`) cover config/secrets, gate/plugin, event mapping
  (including a 250-round tool loop), run lifecycle/stop/abort/isolation, `callTool`
  idempotency and a 120-round adapter loop. Two gated real-core e2e tests
  (`H1BOT_HARNESS_E2E=1 bun test test/e2e.deepseek.test.ts`) boot the vendored core
  against a local OpenAI-compatible SSE server and assert `reasoning_effort:
  "medium"`, `parallel_tool_calls: false`, two sequential `read` calls, tool results
  fed back, a permission check per call, reasoning/text events, and that a denied
  call is blocked and reported back to the model. 2 pass in ~8s.
- Blocker for S0 (not edited here): a clean install cannot resolve
  `@h1bot/pty-win32-x64` from `packages/opencode-core/packages/process-daemon/npm/
  index.js`; the renamed entrypoint requires `@h1bot/pty-${suffix}` while
  `optionalDependencies` still install `@opencode/pty-*`. Locally worked around with
  a gitignored junction (`.../npm/node_modules/@h1bot/pty-win32-x64` →
  `@opencode/pty-win32-x64`); the committed fix belongs to S0.
- `bun run lint`, `typecheck` and `build` are green in the package. The worktree has
  no vendored `node_modules` of its own; the e2e ran on junctions to the main
  checkout's installed tree (gitignored, not committed).
### S6
- `packages/safety` implements P1–P15. Layers, bottom-up: `SafetyError`/
  `ApprovalRequiredError` with stable `SafetyErrorCode`; strict per-tool input
  schemas; lexical + `realpath` bounded workspace; snapshot/revert journal;
  permission levels, policy, shell classification and the approval gate; the
  permission engine (evaluate → authorize → single-use grant); `SafeExecutor`
  (authorize → consume grant → validate → snapshot → run → redact → audit);
  `Redactor` + redacting logger; OS secret stores; loopback API guard.
- Decisions worth knowing for later sessions:
  - Shell never goes through a shell. `argv` arrays are spawned directly; a
    `command` string is tokenized with metacharacters (`| & ; < > $ ( ) { } [ ]
    * ? ! #` and newlines) refused. Explicit program paths must resolve inside
    the workspace, so callers use bare names (`bun`, `git`) and let the OS PATH
    lookup find them.
  - Every declared path field is checked by the policy (no approval can override
    an escape) and again by the bounded workspace on disk.
  - Approvals bind task + bot + workspace + tool + hashed input, are single-use,
    and mandatory approvals (delete/network/browser/computer) cannot be
    remembered. Always-approve flags are task/bot scoped, expire and have a use
    cap.
  - `toolInput` in an approval record is redacted; only a fingerprint of the raw
    input is stored. Audit entries hold no input or output.
  - API guard: token only in `Authorization: Bearer` / `x-h1bot-token` (never in
    the query string), literal loopback `Host` + listening port, loopback or
    declared app `Origin`, `Sec-Fetch-*` must describe a programmatic request,
    JSON bodies with declared `Content-Length` and a 1 MB cap, cookies refused,
    CSP + `X-Frame-Options: DENY` on every response (errors included).
  - Secrets: Windows Credential Manager via PowerShell P/Invoke and macOS
    Keychain via `security`, both fed on stdin so values never reach argv; values
    are stored as `h1b1.` + base64url. Linux has no approved store yet, so
    `createOsSecrets()` throws `SecretStoreUnavailableError` instead of falling
    back to plaintext.
- Tests: 247 across 11 files (`bun test`), including adversarial cases for
  path/symlink escapes, approval replay and fingerprint mismatch, shell
  injection, prototype-pollution input, DNS-rebinding Host values, duplicate
  headers, CORS preflights and secret redaction. `typecheck`, `build` and `lint`
  exit 0. No test touches the real Credential Manager or Keychain; the platform
  stores are exercised through an injected `CommandRunner`.
- Open items / not claimed:
  - R10 stays unticked: the workspace snapshot/revert side is done and exposed as
    `SafeExecutor.revert`, but checkpoint ids, retention and task wiring belong
    to S4.
  - `network`, `browser`, `computer` have permission profiles but no local
    implementation; `SafeExecutor` refuses them with `tool_not_supported`.
    S8's MCP tools need a registered profile and an executor branch.
  - P14 is verified against fake command runners here, not against a live
    credential store on this machine. A manual smoke run on Windows/macOS before
    release is recommended.
  - No changes were needed in `packages/contracts`; no contract requests filed.
### S7
- `packages/runtime-server` is the only loopback API. `node:http` binds `127.0.0.1`
  on port `0`; the `LocalApiGuard` is created after `listen` so it knows the real
  port, and every route goes through it. The per-launch token lives only in
  memory and in the `0600` descriptor file (`{url, host, port, token, pid,
  version, startedAt}`), never in diagnostics, logs or URLs. A pid+timestamp
  instance lock with heartbeat refuses a second server and reclaims a stale one.
- Boot (`app.ts`) opens the durable runtime, reclaims stale leases, auto-resumes
  queued/reclaimed tasks once, and exposes the same handler to Electron and to
  tests. The HTTP layer covers bots, tasks/todos, transitions/start/pause/cancel,
  checkpoints, approvals, sessions/active, secrets, pairing, config/links,
  bootstrap, health and diagnostics. SSE (`/api/tasks/:id/stream` and
  `/api/events/stream`) replays durable history first, then live events.
- Entitlement is cached as JSON (`0600`, 60 s TTL, 24 h offline grace) with the
  account and device count. `refresh()` never substitutes the stale copy for a
  failed fetch, so the grace window is real. `checkCreateBot` /
  `checkStartTask` block only new work; history and running tasks stay readable.
- A7 is enforced twice: the server checks the cached plan before `POST /api/bots`
  and before start/resume/transition-to-running, and the desktop bridge calls
  `canCreateBot` / `canStartTask` before the same actions for a friendly refusal.
- `ApprovalGate` pending rows are mirrored into runtime events and the
  `waiting_approval` state; decisions go to the gate first and fall back to
  `runtime.approve` for durable approvals. Bot workspace folders live in a
  sidecar (`bot-workspaces.json`) because S4's bot row has no folder column.
- Diagnostics are secret-free by construction: the export contains plan state,
  lock/recovery, counts and classified errors, never the launch token or a
  secret value. `GET /api/diagnostics` and `/api/diagnostics/export` back the
  Settings export button.
- `apps/desktop/src/bridge` is renderer-safe (no `node:*`): `LocalApiClient`
  (bearer + JSON + SSE), `HttpRuntimePort`, `HttpSecretsPort`, pairing,
  entitlement checks, event→thread mapping and `createLiveDesktop`. The shell
  hands the URL + token through `__H1BOT_LOCAL_SERVER__`; `main.tsx` falls back
  to the mock when no server is available or a dev preview is requested.
  `links.ts` is now mutable via `configureLinks` from `/api/config` — no
  placeholder URL remains in the renderer path.
- `Workspace` persists bot create/edit/delete through the backend, refreshes
  bots/threads/live steps from bootstrap + SSE, and gates new bots/tasks. Secrets
  remain write-only (`HttpSecretsPort.get` refuses instead of pretending absence).
- Tests: 55 server (`bun test`) covering the guard/meta routes, bot/task/approval
  flows, A7, checkpoints, SSE replay, lock/recovery, entitlement cache and exit
  behavior; 88 desktop (`vitest`) including 19 bridge tests for auth headers,
  body-less POSTs, SSE chunking, event mapping, entitlement gates, diagnostics
  export, descriptor parsing and link replacement. Typecheck, lint and build pass
  for both packages.
- Caveats: **H7 is unticked and waiting on a real-model smoke run.** The UI →
  local server → runtime → harness path is wired and tested with `FakeHarness`,
  but no run has used a live model key yet. D11, G1, G2 and D13 stay unticked:
  they need S9's packaged shell/deep-link hand-off and a real Electron run before
  they are honest claims. No `packages/contracts` changes; no contract requests
  filed.
### S7b
- `packages/runtime-server/src/automation.ts` owns one long-lived `AutomationManager`
  per server process and exposes it as `AutomationService`. `app.ts` builds it after
  the event hub, starts it once the entitlement cache is refreshed and closes it on
  both shutdown paths, so scheduled runs share the same `DurableRuntime` and
  permission engine as interactive work. There is no persistence: triggers and
  workflows live in memory and are re-created by their callers on boot.
- Routes: `GET/POST /api/automation/workflows`, `DELETE /api/automation/workflows/:id`,
  `POST /api/automation/workflows/:id/run`, `GET/POST/PATCH/DELETE
  /api/automation/triggers`, `POST /api/automation/triggers/:id/fire`,
  `GET /api/automation/templates`, `POST /api/automation/tick`,
  `POST /api/automation/webhooks/:triggerId` and
  `GET /api/automation/events/stream`. Every route checks the cached plan through
  `automationAccount()` and fails closed with `403 account_required`; the webhook
  route still sits behind the loopback guard, so the launch token is required.
- Event routing stays split: runs started by automation are ordinary durable tasks,
  so their events go through `RuntimePort.appendEvent` and reach
  `/api/events/stream` plus durable history. Trigger-only events (fired, skipped,
  deduped) use a separate bounded `AutomationEventFeed` on
  `/api/automation/events/stream` so they cannot masquerade as task history.
- `/api/bootstrap` includes `routines` only when `features.automation` is on and an
  account is present; a gate error downgrades to no routines instead of failing the
  snapshot. The desktop bridge maps them to `RoutineRecord`, and `Workspace` calls
  `setRoutineState` with an optimistic update and rollback on failure. Mock data is
  still the fallback when no live server is attached.
- One redactor: S6's `@h1bot/safety` `Redactor` is now the only implementation.
  `packages/runtime` registers secrets with it, `packages/runtime/src/redactor.ts`
  is deleted and `@h1bot/safety` is a real dependency of `@h1bot/runtime`
  (`tsconfig` gained `lib: ["ES2023"]` for `toSorted`). Secret hygiene tests cover
  the S6 pattern rules in tool output.
- Tests: 6 end-to-end automation server tests (trigger CRUD/fire, workflow register
  and run, templates, SSE, gated 403), the existing 55 server and 144 desktop
  tests, 43 runtime tests and the full safety suite pass; typecheck, lint and build
  pass per package.
- **H7 real-model smoke is repeatable (2026-11-06).** `bun run smoke:real`
  (`scripts/smoke/real.ts`, documented in `docs/SMOKE.md`) is now the committed
  version of the check. It reads a dev-only `.env` (`H1BOT_DEV_ENV=1`; refused
  when `NODE_ENV=production` or in a packaged build), maps `API_KEY`, `BASE_URL`
  and `MODEL_NAME` onto the OpenAI-compatible provider, and runs the server in a
  child process so the parent can kill it mid-step. The landed run passed all six
  checks (`reclaimed`, `resumable`, `resumed step`, `done`, `report.md`,
  `logs clean`) in 36.0 s with a real model.
- The first H7 run (2026-11-06) used a throwaway script (since replaced) and
  booted `startLocalServer` on the normal loopback path with the S5 harness,
  created a bot with `restricted_shell`, and ran a two-todo task: the first todo
  called `shell`, which blocked in `waiting_approval`. The approval was granted,
  the child process was `SIGKILL`ed while the task was `running`, and a second
  process was started on the same SQLite file one lease TTL later. Boot reported
  `reclaimed=1` and `resumable=1`, the resumed step asked for approval again, and
  after the second approval the task reached `done` with `report.md` written in the
  workspace. Events after the restart include `stale_process_recovered` and
  `step.start {resumed:true}`. No real DeepSeek key was available on this machine,
  so the run used the OpenAI-compatible provider path against the local 9Router
  gateway (`deepseek/zro-free` -> `zro/glm-5.3-flash`); the provider/model mapping
  and key handling are the same code paths H3 covers. The smoke used the HTTP API
  plus bootstrap routines, not an Electron window; the desktop bridge mapping is
  covered by the renderer tests.
- Caveats: the automation path never forwards `RuntimePort` events into
  `AutomationManager.handleEvent`, because automation appends its own events to
  task logs and an event trigger on `task.*` would feed back into new runs; event
  triggers can still be fired explicitly. Nothing here changes
  `packages/contracts`.
### S8
- `packages/automation` implements the S8 surface against `RuntimePort`,
  `PermissionPort`, `EntitlementPort` and `SecretsPort`; it depends only on
  `@h1bot/contracts` and does not import other feature packages. X1–X3 and X5–X10 are
  complete; X4's API/MCP path and the M1–M3/P16 scaffolding are in place but those
  five items stay unticked (see the gap list below).
- Triggers: manual, event, HMAC-signed webhook (timestamp window, delivery dedupe),
  cron and external source polling. Every firing writes a ledger entry; webhook/tick
  replays are ignored. `tick()` drives schedules and external cursors.
- Workflows: deterministic interpreter for conditions, the full action catalog,
  branches and bounded loops. Every run creates a `RuntimePort` task and saves a
  checkpoint per executed step; tool calls route through the execution engine, so
  permission checks and human approval apply. Template actions (`templateId`) render
  into the child task goal/instructions/todos.
- Execution: `ExecutionEngine` over injected adapters. Browser and computer adapters
  fail closed without a driver; the API adapter enforces https, private-host denial,
  host allow-list, timeout, response truncation and credential scrubbing. MCP tools
  (local and remote) are adapters, and the MCP host routes `tools/call` through the
  same engine.
- Plan gating: `AutomationGate` fails closed on a missing/expired plan or missing
  `automation`/`integrations` feature. Integration catalog visibility uses the same
  entitlement check.
- Delegation (P16): review denies self/cycle/cross-account/depth/limit/allow-list and
  permission escalation; cross-bot or restricted-shell hand-offs require human
  approval. Delegated runs create child tasks with `parentId`.
- NEXT items are implemented but default to `false` in `NEXT_ITEM_FLAGS`
  (`memory`, `learnedWorkflows`, `alwaysOn`, `cloudVm`, `delegation`). M1 memory
  redacts credential-shaped keys in learned-workflow proposals; M2 adds proactive
  policies; M3 is a provider interface with lifecycle tracking, not a live provider.
- Tests: 269 across 17 files, including adversarial cases for bad signatures/stale
  timestamps, replay dedupe, disabled entitlements, permission denial, approval
  rejection, private hosts, credential leakage and delegation cycles. `typecheck`,
  `build` and `lint` exit 0.
- Contract requests filed: `RuntimePort.appendEvent` (durable automation events) and
  SQLite table names for automation definitions/memory/ledger. Until they land,
  events use a local sink and registries/ledger are in memory; both are injected
  interfaces, so swapping in S4 implementations needs no caller changes.
- Not claimed / unticked on purpose:
  - **X4 (execution engine):** API and MCP execution are real, but browser and
    computer are only injected driver interfaces. There is no Playwright/CDP or
    OS-input implementation, so both fail closed, and S6's safety executor still has
    no registered `browser`/`computer` profile, so the engine cannot be reached
    through it yet.
  - **M1 (memory, context, learned workflows):** memory is in-memory only (no SQLite
    persistence), is not consulted automatically during agent or workflow runs (only
    an explicit `remember` action and the `recall` API), has no context-window or
    compaction management, and learned workflows only produce disabled proposals —
    there is no review/enable/reuse path.
  - **M2 (always-on, scheduling, computer environments, proactive work):** the
    proactive loop and per-policy cadence/caps exist, but policies and last-run
    counters are in memory (lost on restart), the loop only runs while the desktop
    process is alive (no OS service or background process), computer environments are
    still absent, and there is no UI/API to manage policies.
  - **M3 (affiliated VM providers):** only `CloudRunnerProvider` plus consent,
    capacity and lifecycle rules exist. There is no affiliated provider adapter, no
    image/networking/SSH or streaming wiring, no metering/billing, and instance state
    is not persisted across restarts.
  - **P16 (delegation safety):** the review rules and the approval path are
    implemented, but the feature is flag-gated off, cycle checks use a caller-supplied
    `ancestry` rather than the durable `parentId` chain, counters and audit live in
    memory and reset on restart, there is no durable audit event
    (`RuntimePort.appendEvent` is still a contract request), and there is no UI/API
    for reviewing delegations.
### L2
- **Automation persistence (adds to S7b/S8's in-memory definitions).** A synchronous
  `AutomationPersistence` interface lands in `packages/automation/src/persistence.ts`;
  `WorkflowRegistry`, `TriggerRegistry` and `TemplateRegistry` accept a `persistence`
  option and write through on register/remove/`markScheduleFired` (corrupt rows are
  skipped rather than dropping the whole load), and `hydrate()` replays saved rows.
  Built-in templates are not persisted (`persistEnabled` flag). The SQLite adapter is
  `packages/runtime-server/src/automation-store.ts` (`SqliteAutomationStore`), reading
  `DurableRuntime.database` (new public getter) so the S8 core never reaches into SQL.
  The table is created by forward-only migration `0004_automation_templates` in
  `packages/runtime/src/migrations.ts`; shipped `0003` is untouched. Because
  `packages/contracts` is frozen, `automation_templates` is not yet in `SQLITE_TABLES`
  — a contract request was filed (workaround = the local `0004`, using the contract
  name with no alias), and `verify()` ignores the extra table until then.
- **Template CRUD over HTTP.** `POST/DELETE /api/automation/templates` register and
  remove user templates; `GET` lists built-ins plus user templates, `?category=`
  filters. A removed template returns `template_not_found`. Templates survive a
  restart, verified by a test that closes and reopens the same DB file.
- **Runtime events now forward into event triggers, with loop protection (L2 closes
  the S7b caveat).** `DurableRuntime.subscribeAll()` registers a whole-server
  subscriber; `flushEvents` dispatches per-handler in try/catch. The server-side
  `AutomationService` owns a serialized `forwarding` queue
  (`subscribeRuntimeEvents`, type-guarded against `subscribeAll`) so a burst of
  events cannot interleave trigger fires. `AutomationManager` only lets its **own**
  tasks trigger more work: `createTask` records every run (runWorkflow, run_task,
  runAgent, delegate) in an `ownedTasks` set, and `handleEvent` checks both that set
  and the durable idempotency-key prefix (`workflow:`/`agent:`/`delegation:`) on every
  candidate event, dropping the events a workflow run itself emits. The test starts an
  interactive task, waits for `automation.trigger.fired`, sleeps past a would-be
  retrigger, and asserts exactly one firing and exactly one workflow task.
- **Razorpay payment adapter (INR).** `apps/api/src/adapters/payment/razorpay-provider.ts`
  implements `PaymentProviderPort`. `parseEvent` gained a `headers` parameter (fake
  provider and billing service pass them through) so the adapter can verify
  `x-razorpay-signature` (HMAC-SHA256 hex of the raw body) and dedupe on
  `x-razorpay-event-id`. Checkout uses `POST /v1/subscriptions` -> `short_url`, plan
  ids from env (`H1BOT_RAZORPAY_*`, only parsed when `H1BOT_PAYMENT_PROVIDER=razorpay`;
  default stays `fake`), and `subscription.charged` maps to `subscription.renewed`.
  `createPortalSession` returns `H1BOT_RAZORPAY_PORTAL_URL` when set, otherwise throws
  honestly (Razorpay has no hosted billing portal). Keys come from env only and are
  never logged or committed. 20 new tests (signature/header verify, event mapping,
  plan-from-id with notes fallback, checkout shape, portal configured/missing, config
  parsing, registry wiring).
- **Lapsed trial → Free with read-only local bots.** In `apps/api/src/domain/entitlement.ts`,
  `toEntitlement` maps `status === 'trial'` with `trialEndsAt <= now` to `plan: 'free'`,
  `status: 'active'`, trial/period end nulled, limits from `PLAN_CATALOG.free`.
  `packages/runtime-server` marks bots beyond `botLimit` read-only (oldest `botLimit`
  writable by `created_at ASC`) and returns `403 bot_read_only` on
  `POST /api/tasks` and `tasks/:id/start|resume`; history stays readable. Paid-plan
  lapse keeps its `expired` semantics. Tests cover the fallback (plan free/active,
  botLimit 2, dates null) and the read-only gating (3 seeded bots, oldest 2 writable).
- **Docs:** `docs/DECISIONS.md` records three decisions (trial→Free, Razorpay INR,
  portal-URL-or-throw). Contract requests appended for the `automation_templates`
  table name. See the relevant notes under S7/S7b/S8 for the pre-existing automation
  behavior this adds to.
### S9
- K1–K5 implemented on `s9-release`: Electron shell (`src/shell/main.mjs`,
  `preload.cjs`) plus typed, unit-tested modules for deep links, native window
  motion, IPC names, release channels and the updater; electron-builder config
  for a per-user NSIS installer (protocol handler rewritten by
  `resources/installer.nsh`) and a universal DMG with hardened runtime and
  entitlements; a notarization hook (`scripts/notarize.mjs`, `xcrun notarytool`
  + `stapler`) that supports keychain-profile, Apple ID and API-key credentials
  and skips cleanly when none are present; `desktop-checks` and
  `release-desktop` workflows; `scripts/publish-downloads.mjs` emitting
  `manifest.json`, `SHA256SUMS` and the exact `H1BOT_DOWNLOAD_*` variables the
  API reads.
- D11 stays **unticked**: the hand-off is implemented — `h1bot://pair?code=…`
  (and `/complete`, `auth`, `/callback`) is parsed strictly (only a pairing
  `code` and optional `state`, never a token), queued until the renderer loads,
  and shown on the device screen without minting a new code; Windows/Linux argv,
  macOS `open-url` and second-instance delivery are wired. It is waiting on the
  end-to-end browser-to-app test: install a protocol-registered packaged build,
  follow the website's `h1bot://pair?code=…` link from a real browser on Windows
  and macOS, and confirm the app opens on the handed-off code. That test needs
  signed installers, which this worktree cannot produce (no certificates, no
  Electron binary).
- D5 window motion is native in the packaged app: the OS window is created
  hidden, scale/fade-in over 460 ms `cubic-bezier(0.2, 0.7, 0.2, 1)` and out
  over 320 ms ease-in from `50% 46%`, with a close handshake, live
  reduced-motion, supersede/settle handling, remembered bounds and no first-frame
  flash. The in-window CSS animation remains the browser/test fallback, and is
  disabled whenever the bridge exists.
- Verification: 125 tests in 18 files pass; `typecheck`, package `lint` and
  `build` pass; root `bun run lint` (deny-warnings) passes. Not run end-to-end:
  no signing certificate, no Apple credentials and the Electron binary was
  deliberately not downloaded, so no real `.exe`/`.dmg`, installer launch,
  notarization, browser `h1bot://` round trip or live update check happened here.
  `apps/desktop/RELEASE.md` lists the manual smoke test.
- Version stays `0.0.0` until the release owner bumps it; with `0.0.0` no real
  update comparison can succeed. K5's rsync mirror runs only when
  `H1BOT_DOWNLOAD_SSH_KEY` and `H1BOT_DOWNLOAD_HOST` exist; otherwise the
  installers and manifest still land on the GitHub release. No contract changes
  were needed.

#### S9 follow-up: the release workflow actually builds

The first `release-desktop` run (42767621785) cancelled in
`Build the NSIS installer` about 25 s in. Reproduced locally: `bun run
build:runtime` fails with `Could not resolve: "effect"` when
`packages/opencode-core/node_modules` is missing. The vendored tree is a nested
workspace with its own lockfile and is **not** in the root `workspaces` list, so
the root `bun install` never touches it. `build-runtime.mjs` bundles the SDK and
the server out of that tree and copies `ws`, `bun-pty` and the native PTY
package from it.

- Both build jobs now run `bun install --frozen-lockfile` inside
  `packages/opencode-core` before packaging. No root workspace config changed;
  the nested install is the documented step in `OWNERSHIP.md`.
- Windows: the NSIS installer is built in CI, its SHA-256 is written to
  `h1bot-<version>-windows-<arch>.exe.sha256` in `sha256sum` format (the
  `.__uninstaller.exe` sibling is excluded) and uploaded with the artifact.
  Verified locally: the hash matches `certutil -hashfile` independently, and
  `bun run package:win` produced `h1bot-0.0.0-windows-x64.exe` (170 MB) plus
  `exe.blockmap` and `stable.yml`.
- macOS: `scripts/build-runtime.mjs` hardcoded the Windows PTY package
  (`@opencode/pty-win32-x64`) and the `.exe` runtime name, so a macOS build would
  have packaged a win32 PTY binary and spawned a nonexistent
  `h1bot-runtime.exe`. Both are now derived from `process.platform`/`arch`; the
  manifest carries the real `runtime` name the shell spawns. `macos-latest`
  builds the runner's arch unsigned (`CSC_IDENTITY_AUTO_DISCOVERY=false`, no
  `CSC_LINK`) and uploads the `.dmg` and its `.sha256`.
- Still not universal: the bundled runtime is the host Bun binary plus one
  host PTY package, so `--mac --universal` cannot lipo-merge. `package:mac`
  keeps its universal flag for a future fix; CI uses the equivalent explicit
  steps for the host arch. `apps/desktop/RELEASE.md` records the reason and what
  a real universal build would need.
### L1
- Scope: W5/W7/D11/D13/G1/G2 re-verified against the real code, DECISIONS
  (1) trial/lapse → Free 2 bots with read-only extras, a cancel/change plan
  page that opens the provider portal, and screenshots of every page/state.
  No contract changes; edits stay in `apps/web`, `apps/desktop` and `docs`.
- **DECISIONS (1)** — `apps/desktop/src/renderer/lib/plan.ts` derives the
  effective status from the entitlement (active Free with a past `trialEndsAt`
  is not locked), computes `effectiveBotLimit` (Free 2 when the plan is
  locked/ended), keeps the earliest-created bots usable, marks the rest
  read-only, and emits `trial-ended`/`free-limit` banners. The workspace blocks
  sends/starts, `BotList` shows the lock and "N bots · M allowed", and
  `NewTaskDialog` disables read-only bots with an upgrade notice. History is
  never hidden.
- **DECISIONS (2)** — currency and provider are not hardcoded:
  `apps/web/src/config/billing.ts` exposes `VITE_CURRENCY` (neutral placeholder
  when unset), prices come from the plan catalog/API, and checkout/portal URLs
  come from the provider (`H1BOT_CHECKOUT_BASE_URL` for the fake provider).
- **DECISIONS (3)** — hosting is recorded as undecided with a recommended
  minimal deployment; nothing in the code assumes a host.
- **Cancel/change plan** — `POST /billing/portal-sessions` is exposed by the web
  client (http + mock), `ChangePlanPage` is routed at `/billing/change-plan`,
  and the billing page links to it; the provider portal URL is never built in
  the browser.
- **Verification** — `bun docs/qa/verify-l1.ts` boots the real `apps/api`
  `createApi` (MemoryStore + FakePaymentProvider) on a real socket, drives it
  with the website's `createHttpApi`, boots the real `packages/runtime-server`
  + durable runtime on a temp directory/`:memory:` and drives bots/tasks
  through its loopback HTTP API, then applies the real desktop plan rules to
  the real entitlement. Result: **48/48 checks passed**; report in
  `docs/qa/verification.md`. W5/W7/D13/G1/G2 are ticked.
- **D11 stays partial/unticked** — the desktop minted a real pairing code
  through the loopback server and the website authorised the desktop with it,
  and the desktop reported the paired computer. The packaged
  `h1bot://pair?code=…` browser → signed-installer hand-off still needs signed
  installers (S9 limitation), so it is not claimed as end-to-end here.
- **Known follow-up (outside L1 ownership)** — G2 passes (the bot's standing
  instructions reach the run), but `packages/runtime-server` copies bot
  instructions onto the task and `packages/runtime` joins bot + task
  instructions, so the model receives them twice. That is S4/S7 code; noted in
  `docs/qa/verification.md` for the owners.
- **Screenshots** — captured with Playwright by
  `bun run --filter @h1bot/web qa:screens` into `docs/qa/screens` (24 website +
  21 desktop states, all non-blank). Website:
  `web-home.png`, `web-home-mobile.png`, `web-product.png`,
  `web-how-it-works.png`, `web-pricing.png`, `web-download.png`,
  `web-downloaded.png`, `web-docs.png`, `web-signin.png`,
  `web-signin-error.png`, `web-signup.png`, `web-signup-error.png`,
  `web-account-signed-out.png`, `web-account-trial.png`,
  `web-billing-signed-out.png`, `web-billing-trial.png`,
  `web-change-plan.png`, `web-change-plan-portal.png`,
  `web-change-plan-signed-out.png`, `web-device-signed-out.png`,
  `web-device-code-minted.png`, `web-device-code-supplied.png`,
  `web-device-code-signed-out.png`, `web-not-found.png`.
  Desktop: `desktop-signin-idle.png`, `desktop-signin-pairing.png`,
  `desktop-signin-waiting_for_browser.png`, `desktop-signin-success.png`,
  `desktop-signin-offline.png`, `desktop-signin-timed_out.png`,
  `desktop-signin-browser_failed.png`, `desktop-signin-device_limit.png`,
  `desktop-signin-email_unverified.png`, `desktop-signin-trial_unavailable.png`,
  `desktop-empty.png`, `desktop-workspace.png`, `desktop-trial.png`,
  `desktop-limited.png`, `desktop-free.png`, `desktop-trial-ended.png`,
  `desktop-expired.png`, `desktop-lease-expired.png`, `desktop-offline.png`,
  `desktop-device.png`, `desktop-approval.png`.
- **Tests/build** — web 96 tests, desktop 153 tests, typecheck/lint/build clean;
  root `bun run lint`, `typecheck`, `test` and `build` ran before the commit.
  The pricing and docs copy no longer claims US dollars and now states the Free
  fallback (the currency note appears only when `VITE_CURRENCY` is unset).
- **S10 gate** — the L1 gate S10 was waiting on is satisfied: the screenshots
  and the end-to-end re-verification of W5/W7/D13/G1/G2 are committed. S10 owns
  its own row, so it is left for that session to move.

### L4
- Shipping a real installer on `l4-release`: the packaged app now starts its own
  local runtime server and renders the production UI only when that server is
  reachable. Built `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe`
  (162.4 MB, unsigned `dev` build), installed it to `D:\Temp\h1bot-accept`, and
  recorded the run in `docs/release/ACCEPTANCE.md` with screenshots in
  `docs/release/evidence/`.
- The runtime is a **child process**, not in-process: the vendored harness needs
  Bun while Electron's main process is Node. It is shipped as a renamed Bun
  binary plus `server.js`, the SDK bundle and the external packages, not as a
  `bun build --compile` binary, because the adapter loads the SDK by
  `new URL(…, import.meta.url)` and a compiled binary cannot see files beside
  itself. `docs/release/RELEASE.md` records the decision and its cost.
- Supervisor (`apps/desktop/src/shell/runtime-server.ts`): curated environment,
  one-line `ready` handshake, descriptor read/adopt, stale-descriptor recovery,
  restart with backoff, `shutdown\n` then kill, log redaction. The shell keeps the
  window closed until `ready` and shows `startup-error.html` on failure.
- The UI is served by the sidecar on `/` (not `file://`): the local API guard
  refuses cross-origin calls, CORS preflights and opaque origins, so document and
  API share an origin. Chromium omits `Origin` on same-origin GET, so the shell
  restates it at the network layer for local-server URLs only; the guard and its
  test are unchanged. Six UI-serving tests added in
  `packages/runtime-server/test/ui.test.ts`.
- Build-time URLs come from `dist/shell/build-config.json`
  (`https://api.h1bot.app`, `https://h1bot.app`), never a hardcoded localhost.
  Packaging ships the renderer both in the asar and as `extraResources`, because
  the spawned process cannot read the asar, and lists `runtime/node_modules`
  explicitly because electron-builder's filters drop it.
- Verified: the installed app opens a `H1Bot` window; `/` returns `200 text/html`;
  `/api/health` is `200` with the descriptor token and `401` without; bootstrap
  reports production links and an unauthenticated account. Removing
  `resources/runtime` shows "The local server did not start" and no mock data;
  restoring it returns to a working window. Desktop 160 tests / 20 files and
  runtime-server 74 tests pass; both tsc projects, oxlint, root lint, typecheck,
  test and build pass.
- Not verified: steps 4–6 (sign in, pair, create bot / run task). `apps/api`
  returns `control_plane_unconfigured` and the renderer's sign-in advances on
  timers rather than through the control plane, so a real signed-in journey needs
  product work outside this package. K6 and Q8 are added to `CHECKLIST.md` and
  stay unticked. Local packaging needed a cleaned `--config.electronDist` copy
  because electron-builder's Electron download kept failing
  (`ECONNRESET`/`504`); `default_app.asar` must be removed from that copy.
### S10

**Release-candidate work, 2026-11-07 (branch `s10-qa`).**

1. **Windows installer signing — measured, and it is unsigned.** `docs/release/RELEASE.md`
   records `Get-AuthenticodeSignature` on
   `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` (current build:
   121,542,126 bytes, SHA-256
   `DE53CEAA45A6805B33318E0C0FAF3BE65EB57C6672CDB143DAB48BEAFC015B26`;
   electron-builder 26.15.7, channel `dev`): `Status NotSigned`, `SignatureType None`,
   empty `SignerCertificate` and `TimeStamperCertificate`. The inner `H1BOT Dev.exe`
   is likewise unsigned, and `dev.yml` declares no `publisherName` or signature. It is
   **unsigned, not self-signed**. The doc lists the three paths to a real certificate
   (PFX file, cloud HSM, Azure Trusted Signing), the electron-builder variables each
   needs, the verification commands, and a CI gate that refuses unsigned beta/prod
   builds. Nothing was shipped signed: a throwaway self-signed `CN=H1Bot Dev`
   certificate was created during QA to try the signing path, the build run afterwards
   was still `NotSigned`, and both the certificate and its `.pfx` export were deleted.

2. **macOS `.dmg` CI plus a manual acceptance checklist.** `.github/workflows/qa-release.yml`
   builds a universal `.dmg` on `macos-14`; it signs and notarizes only when Apple
   credentials are present and otherwise says so in the summary. The `require_signed`
   input turns a missing certificate into a failure, `hdiutil verify` checks the image,
   and `codesign`/`spctl` output plus the artifact are uploaded. `docs/release/ACCEPTANCE.md`
   is the human pass: install, launch, sign in, `h1bot://` pairing (with negative cases),
   run a task, kill and resume, update check, uninstall, and a result log.

3. **macOS keychain adapter reviewed and fixed; the smoke test now runs on a Mac.**
   `packages/safety/src/secrets/macos.ts` had the same class of bug as the Windows
   adapter: values were interpolated into a multi-line `security -i` script and quoted
   ad hoc, so a hostile pasted value could break out of its line. It now validates
   `serviceName` against the shared safe charset, emits exactly one unquoted
   charset-restricted `security -i` command, and reads the item back after writing to
   catch a silent `-i` failure. `qa/keychain-smoke.ts` creates a throwaway macOS
   keychain (restored and deleted afterwards), round-trips a hostile value, checks the
   raw encoded storage form, and rejects a hostile service name; the Windows path is
   unchanged. Verification: `packages/safety` 251 pass / 812 expects, typecheck and lint
   clean; `bun x tsc -p qa/tsconfig.json` and `bun x oxlint qa` clean;
   `bun qa/keychain-smoke.ts` on Windows 15/15 PASS.

4. **Deployment for one VPS + Docker Compose.** Decisions are recorded in
   `docs/DECISIONS.md` (INR + Razorpay; one VPS, Caddy auto-TLS, Bun API container,
   Postgres 17 container with a volume). `deploy/` contains the compose file, both
   Dockerfiles with build-context dockerignores, the two Caddyfiles, `backup.sh`,
   `.env.example` and a README with the full env-var table (including
   `H1BOT_PAIRING_SECRET` and the payment keys, no real values). Verified against a real
   Docker daemon: both images build, `postgres` and `api` come up healthy, migrations
   `001`–`003` apply, and Caddy routes `/` → web (200 text/html), `/api/*` → API with the
   prefix stripped (200 JSON), assets 200, and non-`/api` API paths 404. Not verified:
   real Let's Encrypt issuance (no public DNS here) and restore against a
   production-sized dump.

**Open blockers, none of them ticked:**

- The packaged shell (`apps/desktop/src/shell/main.mjs`) never starts the runtime server
  nor sets `__H1BOT_LOCAL_SERVER__`, so a packaged build falls back to mock data. Every
  end-to-end item in `ACCEPTANCE.md` is blocked by this (§0 of that file).
- `H1BOT_PAYMENT_PROVIDER=razorpay` throws at boot: `apps/api/src/adapters/payment/index.ts`
  only implements `fake`. The env example therefore defaults to `fake` and marks
  `RAZORPAY_*` as *not read yet* until the adapter (S2-owned) lands.
- `apps/web` hardcodes `USD`: INR needs `apps/web/scripts/generate-pricing.ts` and
  `apps/web/src/content/plans.ts` switched to `INR`/`en-IN`.

### L7
**Device pairing end to end, 2026-11-10 (branch `l7-pairing`, rebased onto `f3df001`).**

The website minted a code and the renderer then pretended to pair: nothing was
actually exchanged, no credential was kept, and the plan came from a mock. This
branch makes the code a real credential hand-off. Protocol and its audit:
`docs/release/PAIRING.md`.

- **Control plane (`apps/api`).** `POST /device/pair` no longer requires a
  session — the single-use code is the proof. It returns `Device` **plus**
  `credential` and `credentialExpiresAt`. The credential is an HMAC token
  (`typ: "device"`, `sub: accountId`, `did: deviceId`, `iat`, `exp`, 30-day TTL)
  and every request carrying it also looks up the device row, so revocation is
  immediate even though the token is stateless. `GET /account`, `GET /device`
  and `GET /entitlement` accept it; logout, profile edits, code minting and
  billing stay session-only. A bearer on `/device/pair` is now optional and must
  match the code's account; missing, wrong, expired, reused and wrong-account
  codes all return the same `400 pairing_code_invalid`. Additive only: the shape
  is requested in `docs/CONTRACT-REQUESTS.md` because `packages/contracts` is
  frozen.
- **Runtime (`packages/runtime-server`).** New pairing service (`redeem`,
  `status`, `retry`) plus routes `GET /api/pairing/status`,
  `POST /api/pairing/redeem`, `POST /api/pairing/retry`. The credential goes to
  `SecretsPort` only (`device.token`); nothing reads it back. The entitlement
  client is built **after** pairing from the build-time API base URL and that
  credential, and a `401` deletes the credential and forgets the cached plan.
  Non-secret settings (endpoint, default model, permission default) live in the
  SQLite `settings` table through a second connection (`settings.ts`), exposed as
  `GET`/`PATCH /api/settings`. The legacy `POST /api/pairing-code` is kept but
  always refuses with an explanation: `control_plane_unconfigured` (409)
  unpaired, `pairing_code_requires_website` (409) paired. Control-plane 4xx
  refusals are translated (409 kept, other 4xx → 400) so the UI can act on them.
- **Shell and bridge (`apps/desktop/src/shell`, `src/bridge`).** The main
  process redeems a `h1bot://pair?code=…` link through the loopback runtime
  (`src/shell/pairing.ts`) and tells the renderer only the outcome state — a
  secret-free object. The bridge stops fabricating an `expired` entitlement:
  unpaired or offline now reads `free`/`active` with botLimit 2, so the app can
  never show "Plan ended" for a computer that is merely not connected.
- **Website (`apps/web`).** `DevicePage` mints the code and opens the deep link.
  It no longer calls `POST /device/pair` itself — the audit entry in
  `PAIRING.md` §7 marks that as the violation it was.
- **Windows credential store.** No shim was needed on the rebased base: `main`
  already carries the real fix. `packages/safety/src/secrets/windows.ts` sends
  the helper script via `-EncodedCommand` and the payload on stdin, because
  `powershell.exe -Command -` executes stdin one line at a time and silently
  drops multi-line blocks — which made every credential operation exit 0 with
  empty stdout. `packages/runtime-server/src/desktop-runner.ts` additionally
  feeds the script to the child one line at a time. Verified on the installed
  app: the credential is present after pairing (`* NONE *` absent) and gone
  after revocation (`* NONE *`). My first pass on the older base carried a
  compose-time `os-secrets.ts` shim for the same bug; the rebase dropped it as
  redundant.
- **Config.** The installed app does not take a control-plane URL from the user:
  `scripts/build-config.mjs` bakes `H1BOT_CONTROL_PLANE_URL` into
  `dist/shell/build-config.json`, the shell forwards it, and `loadServerConfig`
  falls back `H1BOT_API_BASE_URL` (dev/beta only) → `H1BOT_CONTROL_PLANE_URL` →
  `https://api.h1bot.app`. A saved `endpoint` setting wins over all three.
  `H1BOT_CONTROL_PLANE_TOKEN` is no longer read.
- **Tests.** 12 pairing/settings cases in
  `packages/runtime-server/test/pairing.test.ts`: happy path, expired, reused,
  wrong account, revoked, persistence across relaunch, and "the API key never
  lands in settings, diagnostics or the database". `apps/api/test/device.test.ts`
  covers the credential, the device-token scope and revocation. A bug this
  surfaced: `control-plane.ts` only parsed a *nested* `{ error: { code } }`
  refusal, while the contract's `ApiError` is flat `{ code, message }`, so every
  refusal degraded to `control_plane_400`; it now accepts both.
- **Gates (final code).** `bun run typecheck` exit 0 (10/10 workspaces);
  `bun run test` exit 0 (desktop 203/25 files, runtime-server 99, api 122,
  web 97, runtime 51, automation 269, safety 251, contracts 41, harness 69,
  design-tokens 4); `bun run build` exit 0 (10/10). `bun run lint` exits 1 on a
  **pre-existing** upstream warning in
  `apps/desktop/src/renderer/data/mock-workspace.ts:385`
  (`unicorn(consistent-function-scoping)`, introduced by `d64c957` on `main`);
  `origin/main`'s copy of that file produces the identical warning, and every
  directory this branch touches is clean under `--deny-warnings`.
- **Packaged acceptance.** Built `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe`
  (170.4 MB, unsigned dev build, packaged with
  `H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:4787`), installed it to
  `%LOCALAPPDATA%\Programs\H1bot`, and drove it with Playwright's Electron
  support against a real `apps/api` over `MemoryStore`. **25/25 steps pass**:
  sign-up → no devices → mint code → deep link → sidecar descriptor → redeem →
  paired (`accountId` present, no `credential` field in the payload) → credential
  present in Credential Manager → `plan=trial` loaded → code replay refused
  (`pairing_code_invalid`) → device listed on the account → settings persisted
  and key-free → dead-port endpoint gives `offline`/`paired` (never plan ended)
  with the cached plan kept → retry recovers → relaunch keeps the credential →
  settings survive → revoke 204 → `revoked`, credential gone (`* NONE *`),
  settings intact. Harness and screenshots: `D:\Temp\opencode\l7-acceptance\`
  (not committed); journey source is reproducible from that directory.
- **Still unticked, with the reason.** **D11** (sign-in and device authorization
  screens) and **Q8** (packaged six-step journey against a live control plane)
  stay open: the renderer (`apps/desktop/src/renderer`, outside this branch's
  allowed scope) still runs the *reverse* pairing UI — the harness recorded it
  showing "Pair this computer … enter this code … Waiting for approval" for a
  code the runtime minted, while the real state underneath said `paired`. It also
  does not poll `/api/pairing/status` and does not render the "Not connected"
  banner from `connectivity.online`. The runtime, bridge, shell and API state are
  real and tested; the screens need a follow-up to consume them. Q8 additionally
  needs a deployed control plane, not a loopback one.

### S10 installed-app acceptance (2026-11-10)

Ran the packaged Windows app from a clean worktree at
`f3df00165f409c78f691e8788cb76db2143339bc` against a local control plane
(`apps/api` + PGlite over TCP) and the local website, with both addresses baked
into the installer through `H1BOT_CONTROL_PLANE_URL` / `H1BOT_WEBSITE_URL`.
Full environment, artifact hashes and the per-step PASS/FAIL table are in
`docs/release/ACCEPTANCE.md`; screenshots in `docs/qa/screens/installed/`.
**The journey fails at pairing; Q8 stays unticked.**

**CI is red before packaging.** No `Release desktop` run had ever existed for
this repo. Dispatched run `42767621785` (`channel=dev`) on `f3df001`: the
`windows` job fails at "Build the NSIS installer" (exit 1), `macos` is
cancelled, `publish` skipped, so there is no CI `.exe` to hash or inspect. The
log is the same failure as locally: `error: Could not resolve: "@h1bot/client"`
at `packages/opencode-core/packages/sdk/src/index.ts:4:29`, then
`[build-runtime] … failed (exit 1)`. Cause: the root `workspaces` list omits
`packages/opencode-core`, so its nested `workspace:*` dependencies are never
linked by the root install. A `bun install` inside `packages/opencode-core`
fixes it locally (1293 packages), but the workflow never runs that, so the
release job cannot produce an installer as written.

**Built and installed a local test installer.** `package:win` from the worktree
produced `h1bot-0.0.0-windows-x64.exe`, 170,392,695 bytes, SHA-256
`0E5058D1…9FDAAABC`, `NotSigned` with no signer. Silent install exits 0 to
`%LOCALAPPDATA%\Programs\H1bot`; Desktop and Start Menu shortcuts point at
`H1bot.exe`; the window title is `H1bot`; the runtime is the real sidecar
(`local-server.json` on a random loopback port, `/api/bootstrap` 200).

**What passed.** Web signup/login, code minting, `h1bot://pair?code=…` focusing
the app and showing the code, and the website's `POST /api/device/pair` (200,
"S10 QA Windows" linked). In the app: native-only window controls, no fake mac
dots, no sample data, no vendor branding, model endpoint + model + key saved
(key lands in Credential Manager as `h1bot/secrets/model.openai-compatible.apiKey`
and appears nowhere in app data or logs), `Ctrl+J` opening the four-tab panel,
and the blocking startup-error screen ("The local server did not start … never
falls back to sample data") when `resources/runtime` is removed.

**Failure 1 — the packaged app cannot get a control-plane session; pairing never
completes.** The runtime child is spawned with a fixed env allowlist that
excludes `H1BOT_CONTROL_PLANE_TOKEN` (`apps/desktop/src/shell/runtime-server.ts`)
and nothing else writes it, so `ControlPlaneClient` is `null`:
`GET /api/pairing` → `{"paired":false,"controlPlaneConfigured":false}`,
`POST /api/pairing-code` → 409 `control_plane_unconfigured`, and
`GET /api/entitlement` → `entitlement:null`,
`error.code=control_plane_unconfigured`. Repro: mint a code on the website, run
`h1bot://pair?code=<CODE>`, authorize it on `#/device/<CODE>` (the website says
the computer is linked and "the app should move past the sign-in screen on its
own"), then watch the app stay on "Waiting for approval in your browser. This
window updates by itself." indefinitely (`07-app-still-waiting.png`). The app
side has no status polling against the control plane, only the local
`/api/pairing`.

**Failure 2 — entitlement and everything gated on it.** With no entitlement the
workspace renders "Plan ended · Free allowance", the rail "New bot" button and
"Create a bot" are locked, and `POST /api/bots` is refused. Consequences: no
bot, no model run, so the approval task, kill-via-Task-Manager/resume, checkpoint
diff/revert, Files tree and Terminal command history (all per-bot views that show
"No bot selected") could not be exercised against this build. A real expired or
read-only plan state could not be produced either; the null-entitlement fallback
is a different state.

**Failure 3 — the endpoint and model do not survive a relaunch.** `Base URL` and
`Model name` are written to `localStorage` (`h1bot.model.endpoint`) by
`apps/desktop/src/renderer/lib/model-config.ts`, but the renderer is served from
the runtime's random-port origin (`http://127.0.0.1:<port>/`). Every launch gets
a new port, so a fresh origin has empty storage: after the restart above,
`localStorage.getItem('h1bot.model.endpoint')` is `null` and Settings would show
empty fields, while the API key remains in Credential Manager. Repro: save an
endpoint and model, quit the app, relaunch, open Settings — both fields are
blank. This also means a resumed task would not have the endpoint it was
configured with.

**Deviation: a feature-code fix the user asked for.** The app drew a second row
of window buttons under the native ones because `readNativeWindowControls`
compared the preload's object (`{overlay,inset,height}`) to `true`.
`apps/desktop/src/renderer/shell/native-window.ts` now accepts the object form and a
regression test covers it (`test/native-window.test.tsx`, 13/13 pass,
`bun run typecheck` exit 0); the rebuilt installer above carries the fix
(`data-window-controls="native"`, `.window__buttons` absent, native minimize hot
spot works). This is the only feature code touched; everything else above is
reported, not fixed.

### L6
- New runtime-server routes: `GET /api/tasks/:id/checkpoints` (summaries with
  snapshot presence, files and bytes), `GET /api/tasks/:id/checkpoints/:checkpointId/diff`
  (per-file `added`/`modified`/`removed`, unchanged files omitted, bounded to 2,000
  files / 24 MiB with a `truncated` flag) and `POST .../revert`. The revert route
  requires `confirm: true`, refuses a `running` task and any `truncated` diff, and
  restores files through `BoundedWorkspace` instead of S4's raw-`fs` `revert`.
  Todos in the checkpoint state are restored with `runtime.setTodos` and a
  `checkpoint.reverted` event is appended.
- `GET /api/workspace/tree` walks one bot workspace read-only through
  `BoundedWorkspace`, caps depth (default 2, max 8) and entries (default 2,000),
  ignores `.git`/`node_modules`/`.h1bot`, reports symlinks without following them
  and rejects traversal with the existing `workspace_escape` error.
- `GET /api/automation/mcp/servers` wraps `AutomationManager.listMcpServers`
  behind the existing integrations gate; `GET /api/pairing` reports
  `{ paired, accountId, controlPlaneConfigured }` without a control-plane call.
- Desktop bridge: `HttpDesktopBackend` gained checkpoint list/diff/confirmed
  revert, workspace tree, MCP list, trigger CRUD/fire and workflow CRUD/run
  methods with bridge-local view types (no new desktop dependency);
  `HttpPairingClient.status()` reads `/api/pairing`; all types are exported from
  `src/bridge/index.ts`.
- R12 lease flake: the test slept a fixed 140 ms hoping to take over A's lease
  mid-step, but under load that timer could fire after A's 250 ms step, so A
  reached `done` first. The step now blocks on a test-controlled barrier, the
  test waits past the 80 ms TTL while A is provably inside the step, B acquires,
  then the step is released. No retries were added; `--rerun-each 50` is green.
- Verified in the worktree: runtime-server 77 tests, desktop 149 tests, runtime
  51 tests, all typechecks/lints and both builds. No CHECKLIST item maps to this
  route-only work (R2, R10, X7 and V2 were already ticked by their owning
  sessions), so nothing was ticked. Known limitation: the confirmed revert does
  not update `last_checkpoint_id` (only `DurableRuntime.revert` does) and leaves
  the Browser tab empty because no browser driver exists yet.

## Merge log

### Merge captain — 2026-11-06

Merged in order, each rebased onto `main` first and gated on root lint (`--deny-warnings`), typecheck, tests and build:

| PR | Branch | Merge commit | Result |
|---|---|---|---|
| #10 | `s4-runtime` | `2c3a048` | PASS |
| #11 | `s7b-wiring` | `ec50a34` | PASS |

- #10 rebased cleanly; `git diff origin/main...s4-runtime --stat` showed only the appendEvent change (validation, redaction, persistence, notification, `test/events.test.ts`, README and notes). `main` already declared `RuntimePort.appendEvent` and the `automation_*` table names, so no contract edit was needed.
- #11 rebased cleanly; no event-handling conflict with #10's redaction work (the shared `Redactor` swap and `appendEvent` validation both survive).
- Skipped because already merged: #1, #2, #3, #7, #9 (`s9-release`). No open PR outside the requested list at the start (`gh pr list` showed only #10 and #11).
- Post-merge on `main` (`ec50a34`): `bun run check` exit 0 (lint, typecheck, web 87, runtime-server 68, api 110 + 1 skip, desktop 145, runtime 51, automation 269, safety 247, contracts 41, harness 67 + 2 skip, design-tokens 4); `bun run build` exit 0; `bun install` in `packages/opencode-core` exit 0; `bun run smoke:real` PASS in 40.3 s (reclaimed, resumable, resumed step, done, report.md, logs clean).
- No tracked `.env`, `.sqlite`, `.db` or `.pem` files before or after the merges; only `.env.example` and `secrets` source modules.

### Merge captain — 2026-11-07

Fresh clone of `origin` into `D:\h1bot-merge`. Only #12 was still open; #10, #1, #3, #2, #7, #9 (`s9-release`) and #11 were already merged. No open PR outside the requested list.

| PR | Branch | Merge commit | Result |
|---|---|---|---|
| #12 | `s10-qa` | `3e8c5e9` | PASS |

- #12 needed two passes: the first merge (`bddec2e`, head `1e1493e`) was followed by a doc-only fix on the PR (`8d15cb7`, correcting the Windows installer claim to unsigned), rebased as `0e3221d` and merged in `3e8c5e9`; GitHub now reports #12 MERGED.
- Per-PR gates: root lint (`--deny-warnings`), typecheck, test and build all exit 0; `bun test qa` also passes on the branch (45 tests across 8 files, 451 expect() calls).
- Post-merge on `main` (`3e8c5e9`): `bun run check` exit 0 in 88.0 s (lint, typecheck, web 87, runtime-server 68, api 110 + 1 skip, desktop 145, runtime 51, automation 269, safety 248, contracts 41, harness 67 + 2 skip, design-tokens 4); `bun run build` exit 0 in 22.6 s; `bun run smoke:real` PASS (reclaimed, resumable, resumed step, done, report.md, logs clean) in 51.4 s.
- No tracked `.env`, `.sqlite`, `.db` or `.pem` files before or after the merges.

### Merge captain — 2026-11-07 (leftovers)

Second round in `D:\h1bot-merge`, starting at `f6af891`. Three open PRs, merged in the requested order (L2 → L3 → L1), each rebased onto `main` first and gated on root lint (`--deny-warnings`), typecheck, tests and build:

| PR | Branch | Merge commit | Result |
|---|---|---|---|
| #14 | `l2-leftovers` | `a34953d` | PASS |
| #13 | `s10-qa` | `57ced88` | PASS |
| #15 | `l1-leftovers` | `21e541d` | PASS |

- #14 rebased cleanly; adds migration `0004_automation_templates` (`main` had 0001–0003, so no number collision). `api` 120 tests; lint, typecheck, test and build all exit 0.
- #13 conflicted in `docs/DECISIONS.md` (both sides added the file): resolved by concatenating L2's ADRs and S10's decisions, keeping both. The `docs/PROGRESS.md` conflict kept the merged S10 row and L2's row and added L1's. No new migration.
- #15 conflicted in `docs/DECISIONS.md` and `docs/PROGRESS.md`: kept the two ADR sets and appended L1's desktop Free-fallback rule plus its Wave 1 decision log (L1's answers to questions 2 and 3 were written before the ADRs and are superseded by them). The table keeps the S10 and L2 rows and adds L1's.
- `packages/contracts` was not changed by any of the three merges; no lockfile conflicts (`bun install` reported "no changes" each round).
- Post-merge on `main` (`21e541d`): `bun run check` exit 0 in 191.5 s (lint, typecheck, web 96, api 119 + 1 skip, runtime-server 72, desktop 153, runtime 51, automation 269, safety 251, contracts 41, harness 67 + 2 skip, design-tokens 4); `bun run build` exit 0 in 25.9 s; `bun test qa` 45 tests across 8 files exit 0 in 20.7 s; `bun run smoke:real` PASS in 48.7 s (reclaimed, resumable, resumed step, done, report.md, logs clean).
- No tracked `.env`, `.sqlite`, `.db`, `.pem`, `.pfx` or `.p12` files before or after the merges — only `.env.example` (`/`, `apps/api/`, `deploy/`) and `secrets` source modules.

### Merge captain — 2026-11-09 (wave 6)

Fresh clone of `origin` into `D:\h1bot-merge2`, starting at `5112672`. Three PRs were open; merged in the requested order (a → b → c), each rebased onto `main` first and gated on root lint (`--deny-warnings`), typecheck, tests and build:

| PR | Branch | Merge commit | Result |
|---|---|---|---|
| #18 | `l6-runtime-routes` | `99c9917` | PASS |
| #17 | `l4-release` | `94364a1` | PASS |
| #16 | `s3-desktop-v2` | `ee5770e` | PASS |

- #18 rebased with conflicts in `packages/runtime-server/src/automation.ts` (kept `registerTemplate`/`removeTemplate` and `listMcpServers`), `packages/runtime-server/src/index.ts` (kept `SqliteAutomationStore` plus the `CheckpointService`/`workspace-tree` exports) and `docs/PROGRESS.md` (kept the S10/L2/L1 rows and notes, added L6's). One follow-up commit (`bb40406`) fixed `unicorn(consistent-function-scoping)` on `releaseStep` in `packages/runtime/test/lease.test.ts` (`let releaseStep!: () => void`) so `--deny-warnings` stayed green. Gates: lint/typecheck/test/build exit 0 (runtime-server 81, desktop 157).
- #17 rebased with conflicts in `CHECKLIST.md` (kept Q1–Q7 ticked and added Q8 unticked), `docs/PROGRESS.md` (kept S10/L2/L1/L6 rows and notes, added L4), `docs/release/ACCEPTANCE.md` and `docs/release/RELEASE.md` (both sides kept, concatenated in order) and `packages/runtime-server/test/helpers.ts` (kept `dbPath`/`dataDir`/`keepDataDir` and `rendererDir`). Gates: lint/typecheck/test/build exit 0 (runtime-server 87, desktop 176).
- #16 needed two passes. Commit 1 conflicted in `main.tsx` (kept v2's live-only boot/`ServiceErrorPage` and re-added L4's `getNativeBridge().startup?.failed(reason)` hand-off inside `fail()`), `SettingsDialog.tsx` (union of `effectiveBotLimit`/`planLine` and `readModelConfig`/`writeModelConfig`), `BotList.tsx` (aria-label keeps both `approvalLabel` and `Read-only.`), `Workspace.tsx` (took v2's single rail `BotList`, empty state, `Thread` and `tools`-based `SidePanel`, while keeping L1's `effectiveBotLimit`/`readOnlyBotIds`/`readOnlyReason`), and `docs/CONTRACT-REQUESTS.md` (every entry from both sides kept). Commit 2 conflicted in `BotList.tsx`, `Workspace.tsx`, `lib/plan.ts`, `styles/app.css` and `test/composer.test.tsx`; resolved to the PR's own merge result (`02e5745`) for those files, which is the true union of v2 and pre-#18 `main`. Three auto-merge artifacts were then repaired: `vite.config.ts` had a duplicate `fileURLToPath` import and two `resolve` keys (adopted the PR's single shims alias and dropped the orphan `src/renderer/dev/node-crypto.ts`), and `test/workspace-plan.test.tsx` still expected the old `Plan ended` chip copy (aligned to the shipped `Plan ended · Free allowance`). Only two intentional deltas remain versus `02e5745` in the renderer: L4's `H1bot` title in `index.html` and v2's `expired` preview fixture. Gates: lint/typecheck/test/build exit 0 (desktop 197).
- Work-panel wiring (item d) shipped after the merges in `1a66c26`. `SidePanel` now takes the live `backend`, the selected `taskId` and a toast callback: the Review tab lists `GET /api/tasks/:id/checkpoints`, loads the checkpoint diff and reverts only after a second confirming click (`POST …/revert` with `confirm: true`); Automation lists `GET /api/automation/triggers`, `/workflows` and `/mcp/servers`; each list refetches when its tab is shown. All of it is gated on `deps.backend`, so the mock/preview deps keep the exact honest empty states unchanged, and the Browser tab stays an honest empty state because no driver or route exists. `DesktopBackend` gained six optional panel methods with neutral, locally declared view types (no `data/types.ts` → `bridge/live.ts` cycle), and the new `test/workspace-panel-wiring.test.tsx` drives the panel through a fake backend (checkpoint list → diff → confirmed revert, triggers/workflows/servers, Browser empty).
- Post-merge on `main` (`ee5770e`): `bun run check` exit 0 in 161.3 s (lint, typecheck; web 96, api 119 + 1 skip, runtime-server 87, desktop 197, runtime 51, automation 269, safety 251, contracts 41, harness 69 + 2 skip, design-tokens 4); `bun run build` exit 0 in 38.9 s; `bun run smoke:real` PASS in 271.6 s (reclaimed, resumable, resumed step, done, report.md, logs clean).
- Follow-up gates with the wiring in place (`1a66c26`): `bun run check` exit 0 in 120.7 s (lint, typecheck; desktop 200 with the 3 new panel tests, web 96, api 119 + 1 skip, runtime-server 87, runtime 51, automation 269, safety 251, contracts 41, harness 69 + 2 skip, design-tokens 4); `bun run build` exit 0 in 23.9 s; `bun run smoke:real` PASS in 28.5 s (reclaimed, resumable, resumed step, done, report.md, logs clean).
- No tracked `.env`, `.sqlite`, `.db`, `.pem`, `.pfx` or `.p12` files before the first merge or after the last — only `.env.example` (`/`, `apps/api/`, `deploy/`) and `secrets` source modules/tests.

### Merge captain — 2026-11-11 (wave 7)

Fresh clone of `origin` into `D:\h1bot-merge-w7`, starting at `f3df001` (after #19). Four PRs were open; merged in the requested order a → b → c → d → e → f (b was already merged, d had no PR):

| PR | Item | Branch | Merge commit | Result |
|---|---|---|---|---|
| #22 | a. release-desktop CI | `s9-release-ci` | `e2e3ad3` | PASS |
| #19 | b. Review/Files wiring | `s3-desktop-v2` | `f3df001` | already merged before the clone, skipped |
| #20 | c. duplicate window controls | `fix/window-controls-duplicate` | `35da2d0` | PASS |
| — | d. icon PR | — | — | no icon PR existed, skipped |
| #23 | e. L7 pairing | `l7-pairing` | `b3997a8` | PASS, after the user approved one removed assertion |
| #21 | f. S10 acceptance docs | `docs/s10-installed-acceptance` | `672ffda` | PASS |

- #22 touches only `.github/workflows/release-desktop.yml`, `apps/desktop/RELEASE.md`, `apps/desktop/scripts/build-runtime.mjs` and `docs/PROGRESS.md`; the Windows job installs the vendored harness and builds the NSIS installer, and a `Release desktop` dispatch at the PR head (`5c8ec81`) was green with the `h1bot-windows` artifact, so the Windows installer is now built in CI.
- #20 is the one-file fix (`apps/desktop/src/renderer/shell/native-window.ts`) plus its regression test (`test/native-window.test.tsx`); no assertion was removed.
- #23 keeps every `docs/PROGRESS.md` and `docs/CONTRACT-REQUESTS.md` entry and adds `docs/release/PAIRING.md`. Its diff stays inside `apps/api`, `apps/desktop/src/{shell,bridge}`, `packages/runtime-server`, the web device page and docs; `packages/contracts` is untouched, no migrations were added, no tracked secret files appeared, and the device credential is written only through `SecretsPort` (never to an env var, file or log). One pre-existing assertion was removed from `apps/api/test/device.test.ts` (an unauthenticated `POST /device/pair` had to return 401; session-less pairing is now the supported flow) and replaced by two broader tests; it was reported and approved before the merge.
- #21 is docs only (`docs/release/ACCEPTANCE.md`, 19 screenshots, `docs/PROGRESS.md`) and conflicted only in `docs/PROGRESS.md`; both sides were kept, L7 then S10 then L6.
- Every PR's `checks` job (`Desktop checks`) was green on its rebased head. The `QA release — macOS DMG` check was cancelled 1–4 s after every trigger (PR sync, rerun and manual dispatch) for the whole run; that is a `qa-release` concurrency cancellation in this environment, not a build failure, and it is the only non-green check.
- Post-merge on `main` (`672ffda`): `bun run check` exit 1 in 0.4 s because it stops at lint, which reports only the known pre-existing `apps/desktop/src/renderer/data/mock-workspace.ts:385` warning and nothing new. Run separately: typecheck exit 0 in 14.7 s; test exit 0 in 73.1 s (web 97, api 122, runtime-server 99, desktop 204, runtime 51, automation 269, safety 251, contracts 41, harness 69, design-tokens 4); build exit 0 in 17.7 s.
- `bun run smoke:real` PASS in 31.7 s (reclaimed, resumable, resumed step, done, report.md, logs clean).
- `Release desktop` dispatched on `main` (`channel=dev`): run [42950384159](https://github.com/harshithKumar12/h1-bot/actions/runs/42950384159) — `windows`, `macos` and `publish` all success; artifacts `h1bot-windows` (161.3 MB), `h1bot-macos` (335.1 MB) and `h1bot-downloads` (0.5 MB); installer `h1bot-0.0.0-windows-x64.exe`, SHA-256 `638ce4d792dcd374af0c71bde10ceca36aa238dbb6fad5fd643b7a06004984c7`.
- No tracked `.env`, `.sqlite`, `.db`, `.pem` or `secret` files before or after the merges beyond the known `.env.example` files and `secrets` source modules; the cloned `.env` stayed untracked.

### S10 QA notes

**Bug found and fixed:** `packages/safety/src/secrets/windows.ts` silently failed every credential
operation on a real Windows machine. The PowerShell script fed to `powershell -Command -` used a
multi-line here-string (`@"..."@`) which `-Command -` (stdin mode) parses line by line, silently
discarding everything after `"@`. This means every `set`, `get`, `delete` and `list` call returned
empty stdout and threw `secret_store_failed`. The fix: send the script via `-EncodedCommand`
(base64 UTF-16LE) and keep the request JSON on stdin. The smoke test now passes all 13 checks.

**QA layout:** `qa/` (not a workspace member, `bun test qa/...`), `qa/docs/RELEASE-CANDIDATE.md`,
`docs/qa/`. Two-mode harness: Mode R (real `DurableRuntime` + injected `StepRunner`) for Q1/Q2/Q3/Q7;
Mode S (direct `SafeExecutor`/`ApprovalGate`/`PermissionEngine`) for Q2 executor tests.

**Q7:** The scripted harness `stream()` was not called in Q7's custom `StepRunner`, so the
`agent.message` event never reached the durable event log. Fixed by calling `harnessPort.stream()`
with a `forward` callback before `context.callTool()` and `harnessPort.stop()` after.

**Tests run:**
- `bun x oxlint qa` — exit 0 (Q1–Q7, checklist-audit, support files)
- `bun x tsc -p qa/tsconfig.json` — exit 0
- `bun test qa` — 32 pass, 0 fail, 451 expect() calls
- `bun test packages/safety` — 248 pass, 0 fail, 800 expect() calls
- `bun qa/keychain-smoke.ts` — 13 pass, 0 fail (real Windows Credential Manager, `h1bot/secrets/` namespace)
- Windows installer: `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` — 121 MB, NSIS,
  **unsigned** (no code-signing certificate on this host), `.blockmap` present. Build command:
  `bun run --cwd apps/desktop package:win`. `Get-AuthenticodeSignature` reports `NotSigned`;
  `CSC_LINK`/`CSC_KEY_PASSWORD` were unset, so electron-builder's signing step had no certificate.

**Q5:** Origin check notes — `Origin: null` is refused by the local API guard; `file://` origin is
allowed by default (`H1BOT_ALLOW_FILE_ORIGIN` defaults true) because the packaged desktop renderer
loads from disk; `h1bot://app` is always in `allowedOrigins`.

**Q6:** Runtime "rollback" = restore the pre-migration backup (SQLite `VACUUM INTO`); apps/api has
no rollback by design (forward-only). The test covers per-migration transaction rollback on failure
plus refusal of tampered/reordered/future/damaged migrations.

### S10 installed-app acceptance, run 2 (2026-11-11)

Second acceptance run of the installed Windows app against a live local control
plane. Full report, step table and screenshots: `docs/release/ACCEPTANCE.md`
(run 2), `docs/qa/screens/installed-2/`. **Q8 and D11 stay unticked.**

Artifacts: CI run 42950384159 `h1bot-windows` installer SHA-256
`638CE4D7…4984C7` verified before install, `NotSigned`, baked to the production
control plane, so the journey used a local-URL build from the same commit
`bcf8675` (SHA-256 `13AE4EA8…24FBEB`, `NotSigned`, `127.0.0.1:8787` /
`127.0.0.1:5174`). PGlite on 5433, `apps/api` on 8787 with the fake payment
provider, website on 5174 built with `VITE_API_BASE_URL=/api`.

Passed: hash check, silent install and launch, web sign-up/sign-in, pairing-code
mint, deep link focusing the app with the code, runtime pairing, bot creation,
revoked-computer handling, offline grace, Free plan bot limit, removing a stale
computer on the web.

Failed or blocked (each one reproduced today):

1. **Re-pair after credential loss → 409 `device_exists`.** Pair, delete
   `h1bot/secrets/device.token` (or reinstall), mint a new code for the same
   account, open `h1bot://pair?code=…`: `POST /api/pairing/redeem` answers 409
   `device_exists`, the runtime stays unpaired and the UI says "Could not reach
   the pairing service". Workaround: remove the computer on the web account page
   first. A reinstall cannot re-pair until that is done.
2. **Relaunch drops to the intake screen.** Close the window normally and
   relaunch: the app shows "Continue in browser / Enter a code" although
   `cmdkey` still has the device credential, `entitlement-cache.json` has the
   trial plan and `/api/pairing/status` is `paired:true` with the bot and task
   intact. Repeating the hand-off and pressing "I approved it" restores the
   workspace. `credentialExpiresAt` also reads `null` after the relaunch.
3. **Renderer keeps the boot snapshot after pairing.** Pairing a running,
   unpaired app leaves "Free", an empty "Signed in as" and the "Reconnect to
   continue" banner until the hand-off is repeated, while `/api/bootstrap` says
   `trial`, `online:true`.
4. **Settings never reaches the runtime (journey blocker).** "Save endpoint"
   writes `localStorage` only (`writeModelConfig`), `GET /api/settings` stays
   `{"endpoint":null,"model":null,"permissionLevel":null}`, bots are created with
   `DEFAULT_MODEL` deepseek and the packaged provider registry only has
   `DEEPSEEK_PROVIDER`. Every task dies with "Stopped (fatal · missing_api_key):
   No API key stored for provider deepseek", so the approval and resume steps
   cannot be reached in the installed app.
5. **"Enter a code" is a dead end.** The screen calls `POST /api/pairing-code`
   (409 for an unpaired device) and has no input field; it shows
   "Could not reach the pairing service".

`bun run smoke:real` with the provided `.env` (same endpoint/key, dev-only path)
passes in 50.7 s — reclaimed, resumable, resumed step, done, report.md, logs
clean — so approval + SIGKILL + resume works at runtime level but not in the
installed app.

### Harness adaptation HX1 to HX16 (branch `harness-adapt`)

Clean clone of `origin/main` (`bcf8675`) at `D:\Temp\opencode\h1bot-hx`, branch `harness-adapt`.
No push to `main`; one PR is opened from `harness-adapt` and left unmerged. Full audit and the
design rule are in `docs/HARNESS-ADAPTATION.md` and `docs/DECISIONS.md`; the per-item status is in
`CHECKLIST.md` under "Harness adaptation (HX1 to HX16)".

- Contracts were frozen once in `aadc7cf`: nine new ports (approval, policy, notification, budget,
  progress, sandbox, credentials, delegation, trigger), mocks, new event types, table names and
  migrations `0005`-`0009` pre-written so the work packages could not renumber them. Follow-up
  `9272bf3` kept `canonical()` lint-clean without an ES2023 lib.
- Seven work packages ran in their own worktrees (`hx-a-safety` ... `hx-g-automation`, at most three
  concurrent) and were merged as `fabe5a7`, `9cb8c0d`, `f6722c4`, `25e0265`, `1f9f8d3`, `c432708`,
  `ba62c5b`: WP-A tiered risk policy `5f792ee`, WP-B durable approvals `cf78e58`, WP-C notifier
  `9bbc3dd`, WP-D budgets/todo graph/take-over `c962d59`, WP-E audit/trajectory/progress `4de183a`,
  WP-F sandbox/credentials `29e8cb6`, WP-G triggers/delegation `64c106a`. No work package edited
  `packages/contracts`, another package's paths or root config; there were no contract requests, and
  the only post-freeze change under `packages/contracts` is `9272bf3`.
- WP-H (`4508b84`, merged `bf2b4e7`) added `HarnessApprovalService`, `bridge.ts`, `budget-runner.ts`,
  the `/api/harness/...` routes and the 12-scenario fake-clock acceptance simulation.
  WP-I (`a40b838`, merged `5a032e2`) added the renderer harness panel (approval inbox and bundle,
  autonomy, why-auto-approved, standing approvals, notifications, budgets, take-over) behind the
  thread menu and the command palette.
- Integration `035a4fe` wired the packages into `DurableRuntime`: budget configure/check/consume
  around every step, `TodoGraph` scheduling with branches parked from `approval_requests`, audit rows
  for state changes, tool calls and approvals, `beginTakeOver`/`endTakeOver`, `options.autonomy`,
  durable per-task `budgetLimits` in `settings`, standing approvals fed to the policy gate with a
  use spent only on an auto-approval, and `policy_decisions` rows so `/why` survives a restart.
  Two acceptance expectations changed with it: an independent branch now runs while another parks
  (HX8, harness call count 1 -> 2), and the dependency test passes `dependsOn` through `createTask`.
- Gates on `harness-adapt` at `035a4fe`: `bun run lint` exit 0; `bun run typecheck` exit 0 (12
  packages); `bun run test` exit 0, 1461 pass / 0 fail (design-tokens 4, contracts 58, notifier 44,
  harness-adapter 76, automation 287, safety 328, web 97, sandbox 27, api 121, runtime 104,
  runtime-server 111, desktop 204); `bun run build` exit 0; `bun test test/harness-acceptance.test.ts`
  in `packages/runtime-server` exit 0, 12 pass / 0 fail / 210 expect() calls in 9.56 s.
- Deliberately not claimed (see the unticked HX rows): trigger deliveries still go to automation
  workflows rather than durable runs (HX5), steps still run in `task.workspaceDir` rather than a
  `FileSandbox` (HX6, no containers or VMs), nothing calls `ProgressLedger` or `guardCompaction` on a
  turn yet (HX9), the adapter emits no `model_call` audit row (HX11), a child's narrowed policy is not
  enforced inside `invokeTool` (HX13), and credential leases are not handed out per run (HX16).
  Notification delivery is at-most-once with no retry or backoff beyond `tick`, and phone approval is
  design-only (`apps/api/docs/APPROVAL-RELAY.md`). `startLocalServer` still injects no policy by
  default, so `/api/harness/why` is empty outside explicit wiring.

### Harness adaptation, wiring round (branch `harness-adapt`, continues above)

The audit in `docs/HARNESS-ADAPTATION-STATUS.md` (`16299f9`) found six items built as libraries but
never called from a production path (HX5, HX6, HX9, HX11, HX13, HX16), one unexercised surface
(the WP-I renderer), and four integration findings (F1-F4). Everything below is on `harness-adapt`;
PR #26 absorbs it and stays unmerged.

- HX5 `df582e9`: `AutomationManager` takes a `TriggerDedupeStore`. With one, a webhook or schedule
  delivery claims `trigger_dedupe` before a workflow starts, and `signalRun` appends `trigger.signal`
  to task history, so a replay - including after a restart on the same database - is a duplicate.
  `startLocalServer` passes `SqliteTriggerDedupeStore(runtime.database.raw)`.
- HX6 `32980f0`: `executeTask` resolves the bot's sandbox once per task (list non-destroyed, then
  `use`, else `create` under `sandboxRoot`), publishes `sandbox.ready` and hands
  `StepContext.workspaceDir` to the step. The durable store needs the runtime's DB, so
  `DurableRuntime.attachSandbox` lets a boot sequence that opens the runtime first attach it.
  `startLocalServer` attaches `FileSandbox` with the configured workspace root.
- HX9 `fcbfb68`: the durable progress artifact is read and written every turn in `buildStepContext`,
  the todo list is folded in and the digest is prepended to the instructions. `packages/runtime/src/progress.ts`
  is parity-tested against the adapter ledger.
- HX11 `3857428`: the adapter accumulates each run's text and token counts and emits one redacted
  `model_call` at finish; `runtime.recordForwardedAudit` appends the durable row, and a malformed
  payload becomes a diagnostic instead of breaking the step.
- HX13 `1fcea91`: `options.delegation` (`DelegationPolicySource`) is read by `gateToolCall`; a tool
  outside the child's allow-list is refused (`delegation_tool_denied`) and a verdict above
  `maxRiskTier` is refused (`delegation_tier_denied`) instead of asking. `approvalOwner` rides on the
  request so the parent's human is the one asked.
- HX16 `b9f8883`: `createHarnessAdapter` takes a `CredentialBroker`; the provider key is leased for
  one run scoped to bot/task/`purpose: 'model_call'` with the provider host, revoked on finish,
  failure and stop, and a broker failure falls back to `SecretsPort` with a `credential.lease_failed`
  diagnostic.
- Pre-flight bundle `5d54d59` (`executeTask` -> `preflightPlan`): the plan is dry-run once at task
  start behind a durable `preflight:<taskId>` marker, every Ask is stored as one bundle, and the task
  keeps running. A step that reaches its ask adopts that row (`DurableApprovalStore.adopt`) instead of
  asking twice, and a plan-level row no step reached no longer holds a finished task in
  `waiting_approval`.
- A2 wiring `cddab78`: `startLocalServer` builds one `TieredPolicy` and gives both the durable runner
  and the in-core `PermissionPort` the same view (`PolicyPermissionGate`, new in `@h1bot/safety`), so
  the legacy gate can no longer disagree with the policy; an Ask fails closed in the agent loop
  instead of holding a promise. Autonomy moved into the runtime (`getAutonomy`/`setAutonomy` over
  `settings` key `h1bot.autonomy:<botId>`, read at every gate evaluation and dry run), the bridge
  reads standing approvals from `standing_approvals` and "why" from `policy_decisions`, boot attaches
  the sandbox, injects the durable dedupe store and a per-run credential broker, and sweeps open asks
  on `H1BOT_APPROVAL_TICK_MS` (default 30 s).
- A3 `58093e9` (merged `2b09105`): desktop tests for all eight harness surfaces plus panel tabs and
  empty/error states, and three real Playwright screenshots at `docs/qa/screens/desktop-v2/`
  (`harness-panel.png`, `harness-empty.png`, `harness-error.png`, 1440x900).
- Acceptance (`packages/runtime-server/test/harness-acceptance.test.ts`) grew to 14 scenarios: 13 adds
  the task-start pre-flight (one bundle, no parking, no re-dry-run after restart) and 14 adds ten hours
  of independent work while an ask stays open.
- Gates on `harness-adapt` (code at `2b09105`, docs on top): `bun run lint` exit 0; `bun run typecheck`
  exit 0 (12 packages); `bun run test` exit 0, 1535 pass / 0 fail (design-tokens 4, contracts 58,
  notifier 44, harness-adapter 81, automation 291, safety 330, web 97, sandbox 27, api 121, runtime
  121, runtime-server 113, desktop 248); `bun run build` exit 0; `bun test
  test/harness-acceptance.test.ts` exit 0, 14 pass / 0 fail / 260 expect() calls in 9.98 s.
- Still not claimed: notification delivery is at-most-once with no retry/backoff beyond `tick`;
  phone approval is design-only; HX6 has no containers or VMs.

### Merge round: PR #24, #25, #26 (2026-11-12)

Clean clone `D:\h1bot-merge-w7`; merge commits only; `main` pushed after each PR; no force-push to
`main`. Start: `main == origin/main == bcf8675`. End: `main == origin/main == 3700722`.

- `#24` merged as `fb315ce` (no rebase required).
- `#25` was docs-only: rebased `71f9fef` -> `da52402`, gates green, merged as `738818d`.
- `#26` rebased onto `738818d`; two conflicts, both resolved by keeping both sides: in
  `apps/desktop/src/renderer/data/mock-workspace.ts` (`unusedInPreview` stays and a module-level
  `const unused = unusedInPreview` feeds the fixture) and in `docs/PROGRESS.md` (the #25 section and
  the harness-adaptation sections both stay). Safety patch `6a74a5a` on top, merged as `3700722`.

**#26 review checks**

- Contracts are additive only: 24 files, 79 new exports, no renames and no collisions.
- Migrations `0005`-`0009` are each used exactly once.
- No test was deleted; no `.skip`/`.only` was added; the four modified tests each gained assertions
  rather than losing them.
- Install enforcement before the patch was an allow-list plus an environment variable; the
  environment path was the gap the patch closes (below).
- Signing key: `DurableRuntime.resolveApprovalKey` generates `randomBytes(32).toString('hex')` and
  stores it in the runtime SQLite `settings` row `h1bot.approval.signing_key`; it survives a restart
  (the restart scenario in `packages/runtime-server/test/harness-acceptance.test.ts`). It is **not**
  the OS credential store.

**Patch `6a74a5a`** (only `packages/safety/src/permissions/tiered-policy.ts` and its tests)

- Dropped `INSTALL_SCRIPTS_ENV_NAMES` and the flag allow-list; the environment can no longer prove
  anything. npm/pnpm/yarn/bun need `--ignore-scripts`; pip/pip3 need `--only-binary=:all:`.
- Tokens after `--` cannot re-enable scripts; `--ignore-scripts=false`, `--no-ignore-scripts`, an
  uppercase flag or a repeated flag with another value all fall back to Ask.
- Tier0 also requires one fully parsed command: no second segment, no redirect (including `2>&1`),
  no dynamic segment.
- Ask when a dependency is a git/URL/local path, when the registry is not the default, or when the
  install reads a config file, requirements list or index (`--userconfig`, `-r`, `-e`, `-i`,
  `--extra-index-url`, ...). Unknown package tool or unparseable command -> Ask; pip is only routed
  for `install`.
- 37 new tests in `packages/safety/test/risk-tiers.test.ts` (`describe('package install scripts')`)
  cover each rule and the bypasses: flag before/after a chained command, pipe, redirect, `2>&1`,
  substitution, negated/repeated flag, env `npm_config_ignore_scripts=true|1`, assignment prefix,
  `env` wrapper, quoting/escape tricks, uppercase program name, git/URL/Windows path/local
  dependency, unknown registry, pip variants and an unknown tool.

**#26 conditions**

- Condition 1 PASS: against a live runtime the key is present in `settings` (`key_len=64`) and
  absent from the diagnostics export, report and events; export top-level keys are
  `report,bots,tasks,events,secretNames` and no `settings` table is included.
- Condition 2 PASS: no flag -> ask/tier2; `--ignore-scripts` -> allow/tier0; env `true` and env `1`
  -> ask/tier2; chained -> ask/tier2; negated -> ask/tier2; `pip --only-binary=:all:` -> allow/tier0;
  local dependency -> ask/tier3.

**Gates**

- `harness-adapt` at `6a74a5a`: `bun run check` exit 0 in 229.9 s; `bun run build` exit 0 in 40.3 s;
  GitHub `checks` pass in 2m20s. The `macOS universal .dmg` job still fails about 1 s after trigger;
  that is the known environmental job and is not the gate.
- `main` at `3700722`: `bun run check` exit 0 in 203.3 s; `bun run typecheck` exit 0 in 57.1 s;
  `bun run test` exit 0 in 206.6 s; `bun run build` exit 0 in 54.6 s.
- `bun run smoke:real` on `main` at `3700722`: **FAIL**, exit 1, 180.7 s,
  `smoke failed: waiting_approval timed out (task state: failed, approvals: 0)`.

**Smoke failure (open, two independent #26 regressions, both reproduced)**

1. `startLocalServer` attaches `FileSandbox` at `config.workspaceRoot` and
   `runtime.sandboxWorkspaceFor` runs every step there. `BoundedWorkspace` requires that root to
   exist: with a missing root the first `mkdir` throws `SafetyError path_not_found`,
   `FileSandbox.create` wraps it as `sandbox_unavailable` ("The sandbox folder could not be
   created."), and the task fails before any approval is created. The smoke creates `data/` and
   `workspace/` but not `H1BOT_WORKSPACE_ROOT` (`<root>/workspaces`); no boot step creates it, and
   `BotWorkspaceStore` only creates the default root for a bot that did not name a folder.
2. With the root pre-created the task reaches `done` in 46.4 s with `approvals: 0`: the step goes
   through `PolicyPermissionGate` under the default autonomy `act_within_limits`, so `mkdir
   smoke-dir` is auto-approved (`preflight.planned: asks 0`, no `policy_decisions` or
   `approval_requests` rows). Before #26 the server used `PermissionEngine` with
   `ApprovalBroker.gate`, which asked for that call. `report.md` also lands in the sandbox folder
   (`workspaces/bot-<botId>`), not the bot's requested `workspaceDir`, so that check would miss it
   either way.
   Both were confirmed with a temporary untracked one-line `mkdirSync` in `scripts/smoke/real.ts`
   plus a kept temp database, then reverted; the tree is clean.

**Secret scan**: `git ls-files | grep -Ei '\.env|\.sqlite|\.db$|\.pem|secret'` returns 16 matches,
all `.env.example`, secrets modules or fixtures (`qa/q3-secret-leak.test.ts`,
`packages/safety/src/secrets/*`). No real `.env`, database, `.pem` or key file is tracked.

**Release blockers**

- The approval signing key lives in the runtime SQLite file; move it to `SecretsPort`/the OS
  credential store before release.
- The policy only proves a scripts-disabled flag the caller supplied. Having the harness add
  `--ignore-scripts`/`--only-binary=:all:` itself is still a follow-up, not part of #26.
- `smoke:real` is red on `main` for the two reasons above (missing sandbox root; the approval
  behavior change under `act_within_limits`).
- ~~The approval signing key lives in the runtime SQLite file~~ — closed by L11 (below): the key is
  now generated into `SecretsPort` as `approval.signingKey`, a legacy `settings` row is migrated once
  and then overwritten on disk, and no copy reaches a log, event, export or file.
- ~~The policy only proves a scripts-disabled flag the caller supplied~~ — closed for every install
  that runs through `@h1bot/safety`'s executor: L11 adds the switch and the environment itself and
  refuses an install it cannot prove. Still open for the vendored agent loop: the
  `execute.before` hook used by `packages/harness-adapter` can only allow or deny a call, so the
  core's own bash tool is gated but its argv is not rewritten. Closing that needs a hook that can
  edit tool input, which is outside L11's scope.
- `smoke:real` is red on `main` for two reasons owned by the separate L10 branch: the sandbox root
  folder is never created (a real task fails `sandbox_unavailable` before any approval) and steps run
  under `act_within_limits`, so `mkdir` is auto-approved where it used to ask. L11 does not touch
  either; its installer, real-task and smoke verification is blocked on them.

**L10: workspace root, per-bot folder binding and a green `smoke:real`** (branch `l10-real-smoke`,
based on `52976b5`)

Both regressions above are fixed, and the smoke now proves what L10 asked for instead of the
pre-#26 behavior.

1. **The workspace root is created before it is used.** `startLocalServer` creates
   `config.workspaceRoot` with `mkdirSync(root, { recursive: true, mode: 0o700 })` in a `try` whose
   `catch` rethrows `The workspace root could not be created: <root>` with `{ cause }`. A missing
   root is now normal startup work, not a task failure; only an impossible root (not a directory,
   permission denied) fails, and it fails at boot with a clear message instead of surfacing later as
   `sandbox_unavailable`. `bun test test/app.test.ts` covers both: the missing root is created
   owner-only, and an unwritable path throws the named error.
2. **A bot with a configured folder is bound to that folder.** `BotWorkspaceStore.set` now records
   only explicitly configured folders (null/empty clears the mapping), and `resolveFor` still
   lazily creates `<workspaceRoot>/<botId>` for bots that never named one. `DurableRuntime
   .attachSandbox(sandbox, root?, hasConfiguredWorkspace?)` and `sandboxWorkspaceFor` return
   `task.workspaceDir` without creating a sandbox when that predicate is true, so the app-data
   sandbox is only for bots without a folder. The root tree route is bounded to the bound folder
   too: `path=../` answers 400 `workspace_escape`. `bun test test/sandbox-workspace.test.ts` and
   `bun test test/routes.test.ts` cover the folder binding, the absent sandbox and the escape.
3. **The approval bridge keeps the tiered policy authoritative.** #26 replaced
   `PermissionEngine` + `ApprovalBroker.gate` with `PolicyPermissionGate`, which turned every
   `ask` into a refusal-or-allow and so produced `approvals: 0`. The new
   `PolicyApprovalPermission` (runtime-server) maps allow/block/ask from the same tiered policy and
   delegates an `ask` to `ApprovalBroker.gate.request(...)`, which publishes `approval.request` and
   syncs `waiting_approval`. The policy package and the approval tiers are untouched.
   `bun test test/policy-permission.test.ts` covers allow, block and ask.
4. **Resume after a crash during an ask.** The gate's ask is in memory, but the pause is durable.
   `executeTask` now treats `waiting_approval` + `resumePlan.kind === 'none'` as a lost in-memory
   ask: it transitions to `running` and re-runs the step instead of parking forever. Only
   `pending` still parks. The resumed step re-asks (new request id) and the approved call runs
   once.

**`bun run smoke:real` is green**, real model from `.env`, 31.2 s, `RESULT: PASS`, 15 of 15 checks:
`bound folder`, `approval asked once`, `parked when killed`, `stale lease taken over`, `fresh
approval after restart`, `approval asked once again`, `resumed step`, `done`, `executed once`,
`report.md in bound folder`, `no sandbox for bound bot`, `draft waits`, `draft command`,
`draft cancelled`, `logs clean`.

The old `reclaimed` check was wrong, not the code: `reclaimStale()` only scans `state = 'running'`,
and a task parked on an approval is `waiting_approval`, so it is reported under
`recovery.waitingApproval` and never in `recovery.reclaimed`. It is replaced by `stale lease taken
over`, which asserts the resumed run owns the task's lease and the dead child's pid is not the
owner. `bound folder`, `executed once`, `report.md in bound folder`, `no sandbox for bound bot` and
the `draft_and_wait` leg are new.

The smoke also caught a setup problem that was not a code bug: the vendored SDK resolves its
siblings from its own workspace, so `packages/opencode-core` needs its own `bun install`. Without
it every run dies `[fatal/core_unavailable] The local harness could not be started`
(`Cannot find package '@h1bot/client'`). `docs/SMOKE.md` already listed the requirement; it is now
in the troubleshooting table too.

Gates on `l10-real-smoke`: `bun run lint` exit 0; `bun run typecheck` exit 0 (10 packages);
`bun run test` exit 0 (design-tokens 4, contracts 58, notifier 44, harness-adapter 81 + 2 skip,
automation 291, safety 367, sandbox 27, api 121 + 1 skip, web 97, runtime 122, runtime-server 118,
desktop 248); `bun run build` exit 0; `bun run smoke:real` exit 0.

### L11: hardening round (branch `l11-hardening`)

Two release blockers from the #26 round, made real rather than documented. Only `packages/safety`,
the key handling in `packages/runtime`, and their tests changed; `packages/contracts` is frozen.
Two one-line edits in `packages/runtime-server` follow the key the runtime now owns.

**The approval signing key moves into the OS credential store**

- `DurableRuntime` resolves the key in `open()` (new private `start()`), in this order: an explicitly
  injected key (tests), a `settings` row left by an earlier build, `SecretsPort.get('approval.signingKey')`,
  then a fresh `randomBytes(32)`. The store is written only through `SecretsPort.set`; the runtime
  never writes the key to SQLite, a file, an event, an export or a log.
- Resolution is async now, so `approvals` and `approvalService` are built in `start()` instead of the
  constructor. `RuntimeOptions.approvalKey` keeps its meaning (a fixed key for tests) and now
  documents the store path.
- Migration from the pre-L11 row is one-way and audited by a test. A plain `DELETE` was not enough:
  the key bytes stayed readable in SQLite free pages. The row is deleted inside the runtime's
  transaction, then `PRAGMA secure_delete = ON`, `VACUUM` and `wal_checkpoint(TRUNCATE)` overwrite the
  freed space and truncate the WAL, so a scan of the data directory finds nothing. This was caught by
  the leak test, not by inspection. If the store cannot take the key the row is left alone: it is then
  the only durable copy, and deleting it would rotate the key on every restart.
- Store failures are not fatal. `DevEnvSecrets` (the dev `.env` source) throws `dev_env_read_only` on
  `set`, and a locked keychain can fail the same way; both now yield a process-only key instead of
  stopping the server. With no `SecretsPort` at all (most unit tests) the key is a fresh per-process
  value: memory only, never persisted, and a restart rotates it - covered by a test.
- `approval.signingKey` is a real secret but not the user's key, so it is hidden from the user-facing
  surfaces: `isInternalSecretName` is exported from `@h1bot/runtime` and filters `GET /api/secrets`
  and the `secretNames` field of `/api/diagnostics/export`. Listing it would invite a delete that
  silently rotates it. Two one-line `packages/runtime-server` edits: `HarnessApprovalService` signs
  with `runtime.approvalSigningKey` (the `settings` read and its `FatalError` are gone), and the two
  list sites filter.
- `packages/runtime/test/approval-key.test.ts` (7 tests): the key lands in the store and nowhere else;
  a restart loads the same key and a token signed before it is still claimed after it; the legacy row
  is migrated, deleted and absent from a byte scan of the data directory; the key never appears in
  events, approvals, steps, audit rows or `settings`, and an event that embeds it is redacted; the
  internal-name predicate; the memory-only fallback rotates across a restart; a short explicit key is
  rejected with `approval_key_too_short`.

**Package-install script safety is enforced by the harness**

- New `packages/safety/src/execution/install-safety.ts`: `hardenPackageInstall(argv)` is a pure
  function returning `hardened` (new argv + environment), `unchanged` (not an install) or `rejected`
  (with a stable reason). `npm`, `pnpm` and `yarn` get `--ignore-scripts`;
  `npm_config_ignore_scripts=true` is added for all three, plus `YARN_ENABLE_SCRIPTS=false` for yarn
  and `BUN_CONFIG_IGNORE_SCRIPTS=true` for bun. `pip`/`pip3` (including `python -m pip`) get
  `--only-binary=:all:` and `PIP_ONLY_BINARY=:all:`, so only wheels install.
- The switch is appended before any `--` terminator, which makes it the last occurrence: a caller's
  `--ignore-scripts=false` or `--no-binary=:all:` cannot win, and package names after `--` are not
  mangled. Every token before `--` is inspected, not just the first positional, because
  `npm --registry https://host install` puts a flag value first and reading it as the subcommand
  would let the install through unhardened.
- Refused instead of run with scripts on: a tool with no proof (`deno install`), an `env` wrapper
  (`env npm_config_ignore_scripts=false npm install`), a compound command or a shell operator in the
  arguments (a `;`, `&&`, `|`, `2>&1` or a flag in a later segment), and an install that reads a
  requirements file, config file or index (`-r`, `-e`, `-f`, `-i`, `--extra-index-url`,
  `--userconfig`, including pip's glued `-rrequirements.txt`). Non-installs (`npm ls`, `npm run
  build`, `bun --version`, `pip wheel`, `npx pkg`) are left exactly as sent.
- `SafeExecutor.dispatch`'s `shell` case calls it after the permission decision and before spawn, and
  passes the extra environment to `runShellCommand`. Hardening deliberately happens *after*
  authorization: the approval fingerprint and risk tier stay exactly what the human saw, and the only
  effect is that scripts are off. A refusal is an audited `SafetyError shell_command_not_allowed`
  carrying `details.reason`; a hardened run reports `install: "<tool> install runs with <flag>"` in
  the tool output, so the evidence is in the transcript and not just in a claim.
- `packages/safety/test/install-safety.test.ts` (20 tests, no skips on this machine): the pure table
  (flag and environment per tool, flag last, before `--`, negation overruled, flag-value-first,
  non-installs untouched) and the refusals above. Two of them go through `SafeExecutor` with an
  auto-approving gate: a fake package manager first on `PATH` records the argv and
  `npm_config_ignore_scripts` the child actually received, proving the caller sent neither, and the
  refused `pip install -r` case asserts nothing was spawned and the refusal was audited.
- The same file also runs a real `npm install` in the bounded workspace against a `file:` dependency
  whose `postinstall` writes `marker.txt`. The install succeeds and the marker is never written, so
  the flag is doing the work, not the test double. `npm` is absent on a bun-only machine, so that
  scenario is `skipIf` rather than a claimed pass; here it ran (20 pass, 0 skip).

**Verification**

- `bun run lint` exit 0; `bun run typecheck` exit 0 (12 packages); `bun run test` exit 0
  (safety 387, runtime 128, runtime-server 113, api 122, web 97, desktop 248, sandbox 27, ...);
  `bun run build` exit 0.
- Not run on this branch, because the L10 sandbox-root bug makes them fail before any approval:
  `smoke:real`, a packaged installer run, and a real task through the local server. They are the
  first thing to rerun after L10 merges and this branch is rebased.

### L9 (2026-11-12)

**S10 run-3 fixes, branch `l9-model-settings-pairing` from `origin/main` `52976b5`.** The seven
failures recorded for run 2 in `docs/release/ACCEPTANCE.md`, fixed and re-run on the installed
Windows app. Nothing in `packages/contracts`, root config, safety or runtime internals changed.

- **Settings.** `packages/runtime-server/src/settings.ts` keeps the endpoint and model name in the
  runtime SQLite and the API key only in the OS credential store (`SecretsPort`, key
  `model.openai-compatible.apiKey`); `GET /api/settings` returns `hasKey`, never the key. New
  `POST /api/settings/test` makes one minimal `chat/completions` call and answers with distinct
  messages for unreachable, rejected key, unknown model and HTTP failure. `SettingsDialog` is
  runtime-backed and `lib/model-config.ts` (browser-storage settings) is deleted.
- **One generic provider.** `DEFAULT_PROVIDER_SPECS` is empty; `defineOpenAICompatibleProvider`
  builds the provider from Settings at run time and `ProviderRegistry` gained an optional
  `resolveMissing`. A bot with no model stores the neutral `unconfigured` placeholder;
  `checkModelReady` returns `model_missing`/`model_key_missing`, `POST /api/tasks` answers 409, and
  the workspace shows "Set up a model" (or "Add your model API key") with the composer closed.
  `modelForBot` falls back to the Settings model, so saving Settings makes existing bots runnable.
  The dev `.env` path (`providerFromDevEnv`) stays dev-only.
- **Relaunch.** `App` boots through `pairing.check()` + `POST /api/pairing/retry`; `status.paired`
  is true even when the probe reports `offline`, so a valid credential opens the workspace and the
  pairing screen only appears without one. The credential expiry is persisted
  (`credentialExpiresAt`) so the offline grace window is real.
- **Typed code.** The "Enter a code" screen (`CodeEntryPage`) calls `POST /api/pairing/redeem`.
  `control-plane.ts` now preserves the control plane's own error sentence (flat or nested,
  <= 300 chars) instead of "The account service refused that request", so wrong, reused and
  expired codes read "This pairing code is not valid. Start pairing again."
- **Re-pairing.** `pairDevice` revokes the same-name active device for the same account on the same
  installation, then inserts a fresh row with a rotated credential; the per-plan device limit is
  still enforced and the web account page keeps its Remove button.
- **Icon.** `assets/brand/app-icon.png` replaced with the supplied artwork (1254 -> 1024 LANCZOS,
  RGBA, no crop); `bun run icons` regenerated `icon.ico`, `icon.icns`, `icon.png`, `taskbar.png`,
  `tray.png`, `tray@2x.png`. Before/after in `docs/qa/screens/installed-3/`.

Gates on this branch: `bun run lint` exit 0; `bun run typecheck` exit 0 (12 packages); `bun run
test` exit 0, 1600 pass / 0 fail (design-tokens 4, contracts 58, notifier 44, harness-adapter 85,
automation 291, safety 367, sandbox 27, api 122, web 98, runtime 121, runtime-server 121, desktop
262 in 33 files); `bun run build` exit 0.

Installed run 3 (full report: `docs/release/ACCEPTANCE.md`, last section; screenshots
`docs/qa/screens/installed-3/`): installer `h1bot-0.0.0-windows-x64.exe`, 170,578,083 bytes,
SHA-256 `64B58C51...2B6C25A`, `NotSigned`, silent `/S` exit 0. Items 1-6 PASS with screenshots;
D11 ticked.

**Not verified, and deliberately not fixed here:** `main` has the known L10 defect where the
sandbox root folder is never created, so a real task fails `sandbox_unavailable` before approval.
On this installed build the task starts with the Settings model
(`{"provider":"openai-compatible","model":"claude-fable-5.1"}`) and then fails
`{"code":"sandbox_unavailable","message":"The sandbox folder could not be created."}`. The
installed app running a task to completion (approval -> kill -> resume) and `bun run smoke:real`
are therefore not proven and must be re-run after L10 merges. **Q8 stays unticked.**


### Merge round: #27 (L10), #28 (L11), #29 (L9) into `main` (2026-11-13)

The three sprint PRs merged in the agreed order with merge commits only (`--no-ff`); `main` was never
force-pushed. Each PR was rebased onto the current `main` first and its own gates ran on the rebased
head before its merge. No PR touched `packages/contracts` and none added a migration, so the freeze
held and no migration numbering clash was possible.

| PR | Branch | Merge commit | Gates on the rebased head | `smoke:real` after merge | State |
|---|---|---|---|---|---|
| #27 (L10) | `l10-real-smoke` | `82a44db` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15, 47.3 s | MERGED |
| #28 (L11) | `l11-hardening` | `2467617` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15, 45.7 s | MERGED |
| #29 (L9) | `l9-model-settings-pairing` | `f41a1f4` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15, 27.4 s | MERGED |

**Conflicts**

- L10 rebased with no conflicts (it was already based on `52976b5`).
- L11: one conflict in `docs/PROGRESS.md`, resolved keeping both sides - the #26 blocker bullets,
  L11's superseded-status bullets, the L10 section and the L11 section are all present.
- L9: conflicts in `docs/PROGRESS.md`, `packages/runtime-server/src/app.ts` and
  `packages/runtime-server/src/server.ts`, all resolved keeping both sides. In `app.ts` each side had
  moved a different store construction earlier in `start()`, so the conflict region held two
  definitions that already existed above it; the duplicates were dropped and both moves kept. In
  `server.ts` the imports were combined (`OPENAI_COMPATIBLE_PROVIDER_ID` plus the L11
  `isInternalSecretName` type import). `bun.lock` was never conflicted and was not regenerated.

**L11 test timeout (the only code-shaped fix in this round)**

L11's new "a real npm install does not run the dependency script" test inherits Bun's 5 s default
while the install it drives is allowed 120 s. Under the full parallel `bun run --filter '*' test` it
took 5028 ms and failed, identically twice; teardown then hit `EBUSY` because the npm child still
held the folder. The test now carries an explicit `}, 60_000)` budget (commit `e860a37` on the PR
branch). No assertion changed; the full gate then passed (safety 387 pass, 0 fail).

**L11 signing-key requirements on merged `main`**

- The key lives only in the OS credential store: `resolveApprovalKey` writes solely through
  `SecretsPort.set('approval.signingKey')` in `packages/runtime/src/runtime.ts`.
- The settings-table copy is migrated once and deleted: `deleteLegacyApprovalKey` runs with
  `PRAGMA secure_delete = ON`, `VACUUM` and `wal_checkpoint(TRUNCATE)` so the old bytes do not stay
  readable in the file.
- No test writes the key to disk, logs, events or exports: `packages/runtime/test/approval-key.test.ts`
  (7 tests) reads every file under the data directory and the event/log stream, and
  `isInternalSecretName` keeps the name out of the user-facing secret list and the diagnostics export.

**Test surface**

- L10: purely additive, 4 files, +186/-0.
- L11: 2 new files (`approval-key.test.ts` 257 lines, `install-safety.test.ts` 367 lines), no deleted
  or loosened test; one `test.skipIf(!npmAvailable)` on the real-install test, which ran here.
- L9: no test file deleted and no `skip`/`only` added. Ten test declarations were renamed or rewritten
  because the behaviour they pinned changed (vendor-specific DeepSeek provider -> one generic
  OpenAI-compatible provider, duplicate-name conflict -> re-pairing rotates the credential, browser
  storage settings -> runtime-backed settings); each has a successor asserting the new behaviour, and
  35 declarations were added. Nothing was loosened to make a gate pass.

**GitHub CI**

- #27 and #28 change no path `desktop-checks.yml` watches, so no checks were created; the local gates
  above are the evidence.
- #29 touches `apps/desktop/**`, so Desktop checks ran on the rebased head `f402fa7` and passed
  (2 min 41 s). The "QA release - macOS DMG" job is cancelled within 3 s on every run of this branch,
  including the run from the day before, so it is a pre-existing no-op rather than a failure.

**Final gates on `main` = `f41a1f4`**

- `bun install` root: exit 0 (454 packages, no changes).
- `bun run check` (lint + typecheck + test): exit 0, 219.9 s - 1630 pass, 0 fail, 3 skip
  (design-tokens 4, contracts 58, notifier 44, harness-adapter 83 + 2 skip, automation 291, web 98,
  api 121 + 1 skip, safety 387, sandbox 27, runtime 129, runtime-server 126, desktop 262 in 33 files).
  Lint reports no warnings.
- `bun run build`: exit 0, 47.8 s.
- `bun install` in `packages/opencode-core`: exit 0 (1351 installs across 1552 packages); its
  lockfile churn was reverted, nothing was blocked for a reason that affects the build.
- `bun run smoke:real` with the repo-root `.env`: **PASS**, exit 0, 58.3 s, 15/15 checks (bound folder,
  approval asked once, parked when killed, stale lease taken over, fresh approval after restart,
  approval asked once again, resumed step, done, executed once, report.md in bound folder, no sandbox
  for bound bot, draft waits, draft command, draft cancelled, logs clean).
- The generated web files (`apps/web/src/api/generated/{operations,types}.ts`,
  `apps/web/src/content/plans.generated.ts`) were reverted after every build; the tree is clean.

**Secret scan**

`git ls-files | grep -Ei '\.env|\.sqlite|\.db$|\.pem|secret|key'` returns 44 matches, all
`.env.example` files, secrets source modules and tests, keyboard/keybind sources, icon assets and QA
screens/scripts (including the new `packages/runtime/test/approval-key.test.ts`). No real `.env`,
`.sqlite`, `.db` or `.pem` file is tracked and the local `.env` is ignored by `.gitignore`.

No installer was built and acceptance was not started in this round.

**S10 run 4 (installed build, `d09982a`, CI run `43469531135`)**

Full report in `docs/release/ACCEPTANCE.md` "Run 4". The journey passes end to end on
the installed build — web sign-up, pairing code, deep link, entitlement, bot, model
settings, a task that asks approval, is killed mid-step, relaunched and finishes with
one execution (`slow-once.txt` 1 byte). Two UI defects were found and are recorded
here with their reproduction; no code was changed in this run.

**D1 — killing the local runtime leaves stale data and no blocking error**

1. With the workspace open and history loaded, kill only the runtime child
   (`h1bot-runtime.exe`; its parent `H1bot.exe` stays alive).
2. The shell restarts the runtime with a new pid and a new loopback port within
   seconds, but the window does not refresh: it keeps the last bot/task snapshot and
   the renderer's local calls fail (`fetch failed`), with no error screen or banner.
3. `apps/desktop/src/shell/preload.cjs` reads `h1bot:local-server:target` once with
   `sendSync`; the `IPC.localServer` message `onRestart` sends has no renderer
   listener, so the dead URL is never replaced. A full app restart is the only
   recovery. If the target were absent, `readInjectedServer` falls back to the mock
   workspace, which is the mode this check is meant to exclude.
4. Evidence: `22-runtime-stopped.png`, `23-runtime-stopped-30s.png`.

**D2 — an approval pending at kill time never settles in the UI**

1. Start a task whose first step needs approval and leave the "Approval needed" card
   unanswered; kill the app (`taskkill /T /F`).
2. Relaunch: recovery parks the task as `waiting_approval`. Resume it
   (`POST /api/tasks/:id/resume`), approve the fresh request in the UI.
3. The task runs once and reaches `done` (`tier2-relaunch.txt` exactly 1 byte,
   `21-tier2-approved-after-relaunch.png`), and the fresh card reads "Approved at 23:31".
4. The pre-kill card stays "Approval needed" (23:30) and the bot chip stays
   "Needs approval / 1 approval needed" while the task is Done — through
   `location.reload()` and a full relaunch (`20-tier2-after-relaunch.png`,
   `21-tier2-done-after-reload.png`). The unresolved thread item is persisted and
   nothing settles it when the approval is answered or the step completes.

Observed, not counted as failures: the deep link pairs the runtime but the window
waits on "Waiting for approval" until "I approved it" is clicked; the revoked app
shows the plain intake screen and the reason (`device_revoked`, "This computer is no
longer authorized. Pair it again.") is only in `GET /api/pairing/status`.

The Tier-2 approval was exercised through `executes_code` (`node -e …appendFileSync…`)
because the trial entitlement is `integrations:false` — the Gmail `send_message` tool is
not available on this plan.


### Merge round: #30 (S10 run 4) into `main` (2026-11-14)

One PR was open when this round started (`gh pr list --state open`), and only that one was merged.

| PR | Branch | Merge commit | Gates on the rebased head | `smoke:real` after merge | State |
|---|---|---|---|---|---|
| #30 (S10 run 4) | `s10-3-installed` | `8f85149` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15, 34.0 s | MERGED |

**What the PR is.** Docs and evidence only: `docs/release/ACCEPTANCE.md` ("Run 4 - 2026-11-13"),
`docs/PROGRESS.md` ("S10 run 4") and 43 screenshots under `docs/qa/screens/installed-3/`; 45 files,
+157/-0. No code, no `packages/contracts` change, no migration, no test file touched, and nothing
changed in `bun.lock`.

**Rebase.** Already based on `d09982a`, so the rebase was a no-op with no conflicts; `main` was never
force-pushed and the PR branch needed no force update.

**Gates on the rebased head `e385fbb`.** `bun run lint` exit 0 (0.4 s); `bun run typecheck` exit 0
(44.2 s, 12 packages); `bun run test` exit 0 (139.9 s, 1630 pass / 0 fail / 3 skip, desktop 262 in
33 files - the desktop suite uses Vitest and ran through `bun run test`); `bun run build` exit 0
(30.9 s).

**GitHub CI.** No workflow watches `docs/**` (`desktop-checks.yml` and `qa-release.yml` filter on
`apps/desktop/**`, `packages/contracts/**`, `packages/design-tokens/**`, `bun.lock`, `package.json`),
so the PR had no checks and none failed; the local gates above are the evidence.

**Test surface.** No test file was deleted, skipped or loosened by this PR - it does not touch tests.

**Merge and verification.** Merged with a merge commit (`--no-ff`) as `8f85149`, pushed to `main`,
and GitHub reports PR #30 `MERGED`.

**Final gates on `main` = `8f85149`.**

- `bun install` root: exit 0 (454 packages, no changes).
- `bun run check` (lint + typecheck + test): the first run exited 1 because Vitest failed to start one
  threads worker (`Timeout waiting for worker to respond` on
  `apps/desktop/test/harness-autonomy-standing.test.tsx`, 253 of 262 desktop tests ran). The tree was
  clean and identical, so the same command was re-run unchanged and passed: **exit 0, 201.9 s**,
  1630 pass / 0 fail / 3 skip, no lint warnings. The failure was worker startup under load, not an
  assertion.
- `bun run build`: exit 0, 35.0 s.
- `bun install` in `packages/opencode-core`: exit 0 (1351 installs across 1552 packages); its lockfile
  churn was reverted.
- `bun run smoke:real` with the repo-root `.env`: **PASS**, exit 0, 34.0 s, 15/15 checks (bound folder,
  approval asked once, parked when killed, stale lease taken over, fresh approval after restart,
  approval asked once again, resumed step, done, executed once, report.md in bound folder, no sandbox
  for bound bot, draft waits, draft command, draft cancelled, logs clean).
- Generated web files (`apps/web/src/api/generated/{operations,types}.ts`,
  `apps/web/src/content/plans.generated.ts`) were reverted after every build; the tree is clean.

**Secret scan.** `git ls-files | grep -Ei '\.env|\.sqlite|\.db$|\.pem|secret|key'` returns 44 matches
before the first merge and after the last, identical both times: `.env.example` files, secrets source
modules and tests, keyboard/keybind sources, icon assets and QA screens. No real `.env`, `.sqlite`,
`.db` or `.pem` is tracked and the local `.env` is ignored by `.gitignore`.

**Open defects.** The run-4 report itself keeps Q8 and D11 unticked: the journey passes end to end but
D1 (a stopped runtime leaves the renderer on a dead target with no blocking error) and D2 (an approval
pending at kill time never settles in the UI) are failing rows. No code changed for them here.

No installer was built and no acceptance run was started in this round.

### S10 run 5 — runtime recovery and approval settlement (branch `l12-runtime-recovery`, 2026-11-15)

Both run-4 defects are fixed and verified on a packaged, installed build; Q8 is ticked.
Full evidence is in `docs/release/ACCEPTANCE.md` ("Run 5"), screenshots in
`docs/qa/screens/installed-4/`, and the PR is open, not merged.

**D1 (runtime stop).** `RuntimeServer` gained `onStopped`/`restart()`; the shell broadcasts
`starting`/`ready`/`restarting`/`failed` over `IPC.localServerStatus`, `IPC.localServerRestart`
is the Retry action, and the preload exposes live `h1bot.localServer.{get,status,restart}`.
The renderer swaps the workspace for a blocking "Local service stopped, restarting" page with
Retry and Export diagnostics, and reloads onto the restarted service's new loopback port.
Re-verifying D1 exposed a supervisor race: `restart()` could kill a half-started server and
leave a stale lease that made the replacement lose the lock race for the whole backoff
("could not restart"). `restart()` now joins an in-flight start, crash restarts go through
`start()`, the readiness handshake ignores a descriptor whose `pid` is not the spawned child,
a `generation` counter drops callbacks scheduled before `stop()`, and `launchWithRetry`
shares one `restartAttempt` budget and reports `onStopped({ willRestart: false })` when it
gives up.

**D2 (stale approvals).** `DurableApprovalStore.expireOpenForTask(taskId, at, { keepBundles })`
expires open rows and unbacked `approval.request` events on `done`/`cancelled`/`failed`/`paused`,
on `waiting_approval` → `running` (`{ onlyEvents: true }`) and in `failTask`; answering an
event-only ask returns `approval_expired`. `recoverInterrupted` sweeps approvals and parks
waiting tasks instead of reclassifying them, so a restart parks the work and an explicit
resume asks afresh. The bridge settles expired and superseded rows and counts only live asks;
the renderer settles the row on `approval_expired`/`unknown_approval` and offers `Resume task`
for a parked task with no live ask. The revoked screen now says "This computer was removed …
Sign in again" instead of dropping to the plain intake page.

**Gates.** `bun run lint` 0, `bun run typecheck` 0, `bun run test` 0 (api 121 pass + 1 skip,
runtime 129, runtime-server 126, desktop 274 in 34 files), `bun run build` 0, `bun run
smoke:real` PASS 15/15 in 39.8 s. Installer: 170,499,641 bytes, SHA-256
`54AD390508636D356756355F00EFF5996DA74B5CB1C47248CBBB0D7CE539C096`, `NotSigned`, silent `/S`
exit 0, local control-plane/site URLs baked for the acceptance run. Run-5 journey on that
build: revoked screen → re-pair → ask → kill the app → relaunch → stale ask settles as
expired with 0 chips → Resume → fresh ask → approve → done with `tier2-once.txt` exactly
1 byte → kill the runtime → blocking screen + Retry + Export diagnostics → reconnects on
the new port. Every row passes.

### Merge round: #31 (L12 runtime recovery and stale approvals) into `main` (2026-11-15)

One PR was open when this round started (`gh pr list --state open`) and only that one was merged.

| PR | Branch | Merge commit | Gates on the rebased head | `smoke:real` after merge | State |
|---|---|---|---|---|---|
| #31 (L12) | `l12-runtime-recovery` | `7fdf927` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15, 32.8 s | MERGED |

**Scope check before touching anything.** 40 files, +1346/-81: `apps/desktop/src/shell` (ipc, main,
preload, runtime-server), `apps/desktop/src/bridge` (live, threads), the renderer connection-state
screens (`main.tsx`, `ServiceErrorPage`, `SignInPage`, `runtime-status.ts`), the approvals
reconciliation in `packages/runtime` (`approvals/store.ts`, `runtime.ts`), tests and run-5 evidence.
It does **not** touch `packages/safety`, `packages/contracts`, root config, `bun.lock`, the approval
signing-key path, or add a migration.

**Rebase.** Already based on `daaac0d`, so the rebase was a no-op with no conflicts; `main` was never
force-pushed and the PR branch needed no force update.

**D1 - the window follows a restarted runtime.**

- `runtime-server.ts` now reports `onStopped({ willRestart })` before retrying, keeps the backoff
  attempt from being skipped, and ignores a descriptor that belongs to an earlier child.
- `main.mjs` broadcasts `starting | ready | restarting | failed`, drops the dead target, and after a
  crash restart adopts the new target and reloads the window at it (dev: the Vite URL with the live
  target from preload; packaged: the sidecar's own origin).
- `preload.cjs` exposes `localServer.get()` (a live synchronous read of the current target),
  `localServer.status(listener)` and `localServer.restart()`; `readInjectedServer` prefers the live
  getter over the global captured at preload time. No URL or query parameter can supply the base URL
  or token - the only `location.search` use is the dev preview fixture, which returns sample data and
  never a server target.
- The renderer blocks with the heading "Local service stopped, restarting", recovers on the shell's
  reload, and Retry asks the shell for a fresh start instead of reloading a dead origin.

**D2 - stale approvals settle.**

- `DurableApprovalStore.expireOpenForTask` settles open rows; `DurableRuntime.transition` calls it
  (plus `approval.expired` events) on `done`, `cancelled`, `failed` and `paused`, `failTask` and
  `cancel` do the same, and `recoverInterrupted` sweeps at boot. A resume only expires unbacked
  events, so a durable ask that a human can still answer survives.
- Approving an ask that only ever lived in the dead in-memory gate is rejected with
  `approval_expired` (or `unknown_approval`) before any execution, and the renderer settles the card
  locally with "This approval expired before it was answered."
- The bot chip counts only `outcome === undefined && expired !== true`; `threads.ts` also settles any
  unresolved row from durable task state and the live gate, so a finished task never keeps a card.

**Rough edges.** A `h1bot://pair` hand-off the shell redeemed (`pairing.ok === true`) goes straight to
the workspace with no "I approved it" step. A revoked device sets the `revoked` sign-in state:
"This computer was removed", "This computer was removed from your account. Sign in again to keep
using H1bot." and a **Sign in again** button.

**Signing key.** `git diff origin/main...pr31 -- packages/safety packages/contracts` is empty, the 17
key-path lines in `packages/runtime/src/runtime.ts` (constant, resolution order, migration, secure
delete, WAL checkpoint) are byte-identical to `main`, and the key still lives only in the OS
credential store under `approval.signingKey` via `SecretsPort`.

**Test surface.** No test file was deleted or skipped and no assertion was weakened. Two test names
changed: "a restart resumes a task parked on approval eight hours earlier" gained ", exactly once"
with extra assertions (one step, one `approval.resolved`, two `step.start` events, one resumed), and
"gives up after the backoff list is exhausted and reports it once" was split into "gives up when the
crash uses the only backoff step" and "gives up when a replacement dies before it reports ready",
which keeps the old scenario and adds `onStopped` assertions. One expectation was updated to the new
cancel semantics: a cancelled task's ask is now `expired` with `decidedBy: 'timeout'` (and
`aborted.rejected` 0) instead of `rejected` by the old reject pass - the row is still asserted settled
and pending is still 0. Every other test change adds assertions.

**Gates on the rebased head `517f072`.** `bun run lint` exit 0 (0.4 s, no warnings); `bun run
typecheck` exit 0 (37.5 s, 12 packages); `bun run test` exit 0 (197.5 s, 1642 pass / 0 fail / 3 skip;
desktop 274 in 34 files through Vitest); `bun run build` exit 0 (58.2 s).

**GitHub CI.** Desktop checks **SUCCESS** on `517f072` (2 min 07 s). The "QA release - macOS DMG" job
is cancelled within 1 s on every run of this repo's PRs, as in the previous rounds, so it is a
pre-existing no-op rather than a failure.

**Final gates on `main` = `7fdf927`.**

- `bun install` root: exit 0 (454 packages, no changes).
- `bun run check` (lint + typecheck + test): **exit 0, 176.3 s**, 1642 pass / 0 fail / 3 skip, no lint
  warnings.
- `bun run build`: exit 0, 39.3 s.
- `bun install` in `packages/opencode-core`: exit 0 (1351 installs across 1552 packages); its lockfile
  churn was reverted.
- `bun run smoke:real` with the repo-root `.env`: **PASS**, exit 0, 32.8 s, 15/15 checks (bound folder,
  approval asked once, parked when killed, stale lease taken over, fresh approval after restart,
  approval asked once again, resumed step, done, executed once, report.md in bound folder, no sandbox
  for bound bot, draft waits, draft command, draft cancelled, logs clean).
- Generated web files were reverted after the build; the tree is clean.

**Secret scan.** `git ls-files | grep -Ei '\.env|\.sqlite|\.db$|\.pem|secret|key'` returns the same 44
matches before and after the merge: `.env.example` files, secrets source modules and tests,
keyboard/keybind sources, icon assets and QA screens. No real `.env`, `.sqlite`, `.db` or `.pem` is
tracked and the local `.env` is ignored by `.gitignore`.

No installer was built and no acceptance run was started in this round; S10 owns run 6.

## C0 — 2026-11-15 (contracts: feedback/waitlist OpenAPI, approval-link relay, six ports, flags, migration ledger)

**Owner: C0. Branch `c0-contracts`, based on `main` at `7b030a5` (the L12 merge).**

Contract-only change: `packages/contracts` and `docs/`. No app behaviour is turned
on. Every new surface is named behind a flag that defaults to **off**
(`DEFAULT_FEATURE_FLAGS`), and nothing outside this branch reads it yet.

### What was added

- **OpenAPI (`packages/contracts/openapi/api.yaml`)**
  - `POST /feedback` (public): `FeedbackRequest` → `FeedbackReceipt` (201), 400, 429.
  - `POST /waitlist` (public): `WaitlistRequest` → `WaitlistEntry` (201), 400, 409, 429.
  - Approval-link relay: `POST /approval-links` (create, authenticated, 200 on an
    idempotent re-post, 201 new), `GET /approval-links/{linkId}` (redacted summary,
    link token), `POST /approval-links/{linkId}/decisions` (signed envelope) and
    `GET /approval-decisions` (desktop long-poll by `installId`, 200 list or 204
    timeout). The summary carries no `capability`; the envelope requires a signature
    and a nonce.
- **Ports + in-memory doubles**
  - `RunbookCatalogPort` / `InMemoryRunbookCatalog` (versioned upsert, retire, filters).
  - `ConnectorPort` / `InMemoryConnectors` (specs hold secret *names* only; a call
    fails closed for an unknown, disabled or unlisted tool).
  - `MemoryPort` / `InMemoryMemory` (scoped upsert, TTL, tag/text recall, forgetScope).
  - `BrowserDriverPort` / `InMemoryBrowserDriver` (host allowlist, ref-based actions,
    base64 PNG double, close).
  - `ComputerDriverPort` / `InMemoryComputerDriver` (bounds-checked actions, stop).
  - `TranscriptionPort` / `InMemoryTranscription` (empty clip = empty text, fatal bad
    MIME, scripted retryable failure).
  - `ApprovalLinkRelayPort` / `InMemoryApprovalLinkRelay` (create/summary/decide/poll).
- **YAML fix**: the `GET /approval-links/{linkId}` 200 `description` held an unquoted
  `` `status: expired` `` scalar; the colon-space made it invalid YAML for a strict
  parser. Only that line changed — the value is now double-quoted and the whole
  document parses (PyYAML 6.0.3, `openapi 3.1.0`, 19 paths, 27 schemas), which also
  lets the OpenAPI assertions in `new-contracts.test.ts` run instead of being
  short-circuited by a parse error. Because the document now parses, the `apps/web`
  build regenerated its tracked contract client (`src/api/generated/{types,operations}.ts`),
  which now carries the new feedback, waitlist and approval-link operations. That diff
  is purely additive generated output; no web behaviour was changed by hand.

### Checklist

`CHECKLIST.md` gains a new appended section, `## Feature build (FB1–FB9)`, with one
line noting the features are gated by this PR's flags and default off, then FB1–FB9
plus FB10 voice input and FB11 computer use. All eleven rows are **unticked**: the
flags are off and nothing is wired into a production path. No existing row was
renamed, renumbered or reticked.
- **Feature flags** (`src/flags/feature-flags.ts`): `feedback`, `waitlist`,
  `approval-link-relay`, `runbook-catalog`, `connectors`, `memory`, `browser-driver`,
  `computer-driver`, `transcription`; all default off.
- **`docs/MIGRATIONS.md`**: reservations only, no SQL. Control plane `004` (F1,
  feedback + waitlist) and `005` (A1, approval-link relay); desktop `0010` (R1,
  runbook catalog), `0011` (M1, memory), `0012` (P1, connectors + driver sessions).
  Next free after these: api `006`, runtime `0013`.
- **Tests** (`packages/contracts/test/new-contracts.test.ts`): 25 new tests over the
  ports, doubles, flags and OpenAPI. No existing test was changed.

### Gates (run on this branch, in this worktree)

| Gate | Command | Result |
|---|---|---|
| Lint | `bun run --filter @h1bot/contracts lint` | **PASS** (exit 0) |
| Typecheck | `bun run --filter @h1bot/contracts typecheck` | **PASS** (exit 0) |
| Test | `bun test` in `packages/contracts` | **PASS** (83 pass, 0 fail, 392 expect calls, 4 files) |
| Build | `bun run --filter @h1bot/contracts build` | **PASS** (exit 0) |
| Root lint | `bun run lint` | **PASS** (exit 0) |
| Root typecheck | `bun run typecheck` | **PASS** (exit 0, 12 workspaces) |
| Root test | `bun run test` | **PASS** (exit 0; 1667 pass, 0 fail across 12 workspaces) |
| Root build | `bun run build` | **PASS** (exit 0) |

The first `bun run test` attempt exited 1 but its detail was lost to my output
filter; the captured rerun is the recorded result above (per workspace: design-tokens
4, contracts 83, notifier 44, harness-adapter 83, automation 291, web 98, api 121,
safety 387, sandbox 27, runtime 129, runtime-server 126, desktop 274 — all 0 fail).

### Honest limits

- Nothing is implemented in `apps/api`, `packages/runtime` or the desktop. The
  OpenAPI is the contract; F1/A1/R1/M1/P1 are **reserved numbers**, not migrations.
  The new `## Feature build (FB1–FB9)` section records FB1–FB11, all unticked, so no
  checklist row claims this contract work is done.
- The relay double checks that a decision carries a signature, a nonce and the right
  scope; it does not verify cryptography. Signature verification against the paired
  device key, and the capability check, stay on the desktop as designed in
  `apps/api/docs/APPROVAL-RELAY.md`.
- `poll({ waitMs })` in the in-memory relay returns queued work immediately; real
  long-poll timing is the server's job.
- `TranscriptionPort` is stateless by design: no audio is persisted, so P1 does not
  reserve a transcription table.

### Merge round: #33 (C0 contracts) into `main` (2026-11-15)

Six PRs were open when this round started; only #33 (`c0-contracts`) was merged. Left untouched:
#32 `s10-5-targeted-retest`, #34 `s11-feedback`, #35 `runbook-section`, #36 `s11-skills-runbooks`,
#37 `c1-approval-links`.

| PR | Branch | Merge commit | Gates on the PR head | `smoke:real` after merge | State |
|---|---|---|---|---|---|
| #33 (C0) | `c0-contracts` | `9f9eaf4` | lint 0, typecheck 0, test 0, build 0 | PASS, 15/15 | MERGED |

**Scope.** 22 files, +2540/-0 on the branch: `packages/contracts` (OpenAPI, seven ports, seven
in-memory doubles, flags, one new test file, README, index) plus `docs/CONTRACT-REQUESTS.md`,
`docs/MIGRATIONS.md`, `docs/PROGRESS.md`. The head commit `aaef9f7` also added the CHECKLIST
section and the regenerated, additive `apps/web` contract client. No `apps/api`, runtime or desktop
feature code, no dependency or lockfile change.

**Rebase.** `pr33` was already based on `7b030a5` (`origin/main`), so the rebase was a no-op with no
conflicts; no `bun.lock` regeneration was needed because the PR does not touch it, and `main` was
never force-pushed.

**OpenAPI parses.** `packages/contracts/openapi/api.yaml` parses with PyYAML 6.0.3:
`YAML OK`, `openapi 3.1.0`, `H1BOT Control Plane API`, 19 paths including `/feedback`, `/waitlist`,
`/approval-links`, `/approval-links/{linkId}`, `/approval-links/{linkId}/decisions` and
`/approval-decisions`. Line 375 is now `description: "Approval summary, including \`status:
expired\` after the deadline"`; the fix commit `aaef9f7` changes exactly that one line in the file
(`git show aaef9f7 -- packages/contracts/openapi/api.yaml` shows one `-`/`+` pair and nothing else),
and the branch adds 398 lines to the file with 0 removals.

`bun test` in `packages/contracts`: **exit 0**, `83 pass`, `0 fail`, `392 expect() calls`, 4 files.
The OpenAPI assertions execute rather than short-circuit: the `OpenAPI additions` describe in
`test/new-contracts.test.ts` runs 5 tests (45 expect calls, `-t OpenAPI`) and the `OpenAPI` describe
in `test/contracts.test.ts` runs 11 matched tests (44 expect calls). The previous head short-circuited
both with 67 pass / 0 fail / 2 errors; the 16 tests that now execute are exactly that difference.

**CHECKLIST.md.** `git diff origin/main...pr33 -- CHECKLIST.md` is **15 added lines, 0 removed**.
The section is appended at the end of the file after the old last line (`- Still not done, and not
claimed: ...`): heading `## Feature build (FB1-FB9)`, a note line stating the flags default to off,
then eleven unticked rows. First new row: `- [ ] FB1 feedback page and API`; last new row:
`- [ ] FB11 computer use` (FB10 is `voice input`). No existing row was renamed, renumbered,
reticked or removed.

**docs/MIGRATIONS.md.** Written from the real sequences:

- `apps/api/src/adapters/postgres/migrations/` holds `001_init.sql`, `002_account_profile_name.sql`,
  `003_pairing_codes.sql`; the ledger reserves F1 `004` and A1 `005`. **Next free for `apps/api`:
  `006`.**
- `packages/runtime/src/migrations.ts` holds `0001_initial` ... `0009_notifications`; the ledger
  reserves R1 `0010`, M1 `0011`, P1 `0012`. **Next free for `packages/runtime`: `0013`.**

Both headers in the ledger state the same numbers, and the "Applied today" list matches the files.

**Flags.** Nine names (`feedback`, `waitlist`, `approval-link-relay`, `runbook-catalog`,
`connectors`, `memory`, `browser-driver`, `computer-driver`, `transcription`) and all nine entries of
`DEFAULT_FEATURE_FLAGS` are `false`; `isFeatureEnabled` returns the explicit override or `false`.

**Ports.** Seven new port modules, each with an in-memory double, all added (none modified):
`approval-relay`/`mock-approval-relay`, `browser-driver`/`mock-browser-driver`,
`computer-driver`/`mock-computer-driver`, `connectors`/`mock-connectors`, `memory`/`mock-memory`,
`runbook`/`mock-runbook`, `transcription`/`mock-transcription`. Each pair is exported from
`packages/contracts/src/index.ts`. `new-contracts.test.ts` exercises every double.

**Test surface.** No test file was deleted, renamed, skipped or loosened: the only test change is one
new file (`packages/contracts/test/new-contracts.test.ts`, 663 added lines, 0 removed), with no
`.skip`/`.only` and no removed `test`/`it`/`describe`. No approval gate was required.

**Gates on `pr33` = `aaef9f7`.** `bun run lint` exit 0 (1.3 s, no warnings; baseline on clean `main`
was also 0); `bun run typecheck` exit 0 (35.8 s, 12 packages); `bun run test` exit 0 (211.2 s, 1667
pass / 0 fail / 3 skip; contracts 83, desktop 274 through Vitest); `bun run build` exit 0 (29 s).
Generated web files were reverted after the build.

**GitHub CI.** Desktop checks **SUCCESS** on `aaef9f7`. The "QA release - macOS DMG" job is
cancelled within 1 s on every PR run in this repo, as in the previous rounds, so it is a pre-existing
no-op rather than a failure.

**Final gates on `main` = `9f9eaf4`.** `bun install` root: exit 0 (454 packages, no changes,
lockfile untouched). `bun run check`: exit 0, 266.5 s, 1667 pass / 0 fail / 3 skip and no
lint warnings. `bun run build`: exit 0, 50.4 s (generated web files reverted afterwards). `bun install` in
`packages/opencode-core`: exit 0; its lockfile churn was reverted.
`bun run smoke:real` with the repo-root `.env`: **PASS**, exit code 0, 48.6 s (script 48.0 s), 15/15
checks (bound folder; approval asked once; parked when killed; stale lease taken over; fresh
approval after restart; approval asked once again; resumed step; done; executed once; report.md in
bound folder; no sandbox for bound bot; draft waits; draft command; draft cancelled; logs clean).

**Secret scan.** `git ls-files | grep -Ei '\.env|\.sqlite|\.db$|\.pem|secret|key'` returns the same 44
matches before and after the merge (`.env.example` files, secrets source and tests, keyboard/keybind
sources, icons and QA screens); no real `.env`, `.sqlite`, `.db` or `.pem` is tracked and the local
`.env` stays gitignored.

No installer was built and no acceptance run was started in this round. Next free migration numbers
after this merge: **api `006`**, **runtime `0013`**.

### S11 — per-bot memory (FB8/M1), branch `s11-memory`, PR #40

**What shipped.** The `MemoryPort` contract from C0 now has a real local implementation,
one context read and one automatic write:

- **Storage.** `packages/runtime/src/migrations.ts` gains `0011_memory`: a
  `memory_entries` table (scope, scope id, key, kind, JSON value, tags, workflow
  status, byte count, timestamps, expiry) with `UNIQUE(scope, scope_id, key)`,
  plus an external-content FTS5 index `memory_entries_fts` kept in sync by
  `memory_entries_ai`/`_ad`/`_au` triggers. Search is real FTS5, not `LIKE`; the
  user's text is tokenised, quoted and prefix-matched, so quotes, dashes and
  `OR` are data rather than query operators.
- **Store.** `packages/runtime/src/memory/service.ts` implements `MemoryPort`:
  `remember` upserts and keeps the id, `recall` hides expired entries, and the
  richer `list`/`search`/`update`/`forgetBot`/`exportBot` methods serve the user
  surface. Kinds are `summary`, `fact` and `workflow`; a workflow carries
  `proposed`/`confirmed`/`dismissed`.
- **Bounds.** Defaults are 256 KiB per scope, 32 KiB per entry and 4 KiB for the
  context block; the entry and scope limits are checked on insert and edit, and
  the context builder stops at the byte limit instead of truncating mid-entry.
- **Redaction.** Every value, key and tag goes through the shared S6 `Redactor`
  before it is measured or written. `packages/runtime/test/memory.test.ts` now
  stores a registered secret plus an `sk-proj-…` key and an `AKIA…` access key
  id, reopens the SQLite file on a second connection, and asserts none of the
  three appears in the `memory_entries` row, in a `memory_entries_fts` MATCH
  result, in `memory.search`, or in `memory.exportBot`.
- **Context.** `DurableRuntime.buildStepContext` is the one call site: it appends
  a bounded `<memory>` block to the step instructions. Only confirmed workflows
  are injected; a proposal waits for the user. When the flag or bot is off the
  method returns `''` and the assembled instructions are unchanged.
- **Capture.** When a run transitions to `done`, `captureSuccessfulRun` stores a
  task summary and a *proposed* workflow template. It is best-effort: a full
  budget never turns a finished task into a failure, and a bot that has not opted
  in captures nothing.
- **Routes.** `packages/runtime-server/src/memory-routes.ts` adds
  `GET /api/memory`, `PUT /api/memory/opt-in`, `POST /api/memory`,
  `GET /api/memory/search`, `PATCH|DELETE /api/memory/:id`,
  `POST /api/memory/forget`, `GET /api/memory/export` and
  `GET /api/memory/workflows` plus `POST /api/memory/workflows/:id/confirm|dismiss`.
  One import and one registration block in `server.ts`; `startLocalServer` opens
  its own runtime with `features: { memory: true }`. With the flag off the module
  returns `false` and every `/api/memory*` request is the same `unknown_route` 404
  as before.

**Opt-in, not ambient.** The runtime-level flag defaults to off for other
consumers. The local server enables it, but `memory.bot.<botId>` in `settings`
must be `1` before any read or write does work, so existing bots behave exactly as
they did. Turning a bot off deletes only the setting; `forgetBot` is the explicit
destructive path.

**Desktop screen.** `apps/desktop` gains a fifth work-panel tab, **Memory**, that
exists only when `GET /api/memory` answers with the flag on for the selected bot:
`SidePanel` probes once per bot, and a route that fails (flag off →
`unknown_route` 404) leaves the four existing tabs exactly as they were.
`MemoryTab` lists every entry with its kind and age, searches through
`/api/memory/search`, edits a value inline as JSON, deletes one entry and forgets
everything behind the same two-click arm the checkpoint revert uses, exports the
`/api/memory/export` bundle, and confirms or dismisses a learned workflow.
`HttpMemoryClient` (`apps/desktop/src/bridge/memory.ts`) is the only new client;
it is reached through the optional `DesktopBackend.memory`, which the mock
backend leaves undefined so previews and existing tests keep four tabs. No other
part of the workspace changed.

**Still open.** No core context-window integration beyond the single
`instructions` append was attempted.

**Migration ordering.** `0011_memory` is the first entry after `0009_notifications`
because R1's `0010_runbook_catalog` has not landed. The check is an exact-prefix
check, not a numeric sort: `RuntimeDatabase.migrate()` in
`packages/runtime/src/sqlite/database.ts` walks `applied[index]` against
`this.migrations[index]`, comparing names position by position. Appending a
number out of order therefore throws `FatalError` with code `migration_mismatch`
(`Migration history mismatch at position N: database has 0011_memory, code
expects 0010_runbook_catalog`) and the app refuses to open that database. R1 must
take the next free number and update `docs/MIGRATIONS.md` before landing its SQL.
That ledger now states the mechanism and the consequence: reservations are
advisory only, and numbers in flight are renumbered at merge, because two
branches cannot both hold consecutive numbers.

**Contract request.** `memory_entries` is not in `SQLITE_TABLES` yet; a request is
appended to `docs/CONTRACT-REQUESTS.md`. `verify()` only requires listed tables,
so the extra table and the FTS shadow objects are inert until S0 adds the name.

**Tests.** `packages/runtime/test/memory.test.ts` (11 tests) covers flag-off
inertness, per-bot opt-in, upsert keeping its id, TTL visibility, FTS search and
query-syntax safety, the stored-row/FTS/export redaction proof, entry/scope
budgets, capture and confirm/dismiss, context injection, no capture without
opt-in, and edit/export/forget. `packages/runtime-server/test/memory.test.ts`
(5 tests) covers the flag-off 404, opt-in, CRUD/search/export/delete, workflow
confirm/dismiss and the 400 paths. `apps/desktop/test/memory-panel.test.tsx`
(10 tests) drives the real panel through `Workspace`: four tabs without a memory
client, no tab when the route fails, list with kind and age, opt-in, search and
clear, inline edit, two-click delete and forget, export, and workflow
confirm/dismiss. `apps/desktop/test/bridge-memory.test.ts` pins every
`HttpMemoryClient` route, and the panel fixture used by `?preview=panel` supplies
the same rows the screenshots show. `smoke.test.ts` now expects the appended
migration name; no test was removed, skipped or weakened.

**Gates (branch `s11-memory`).**

| Package | lint | typecheck | test | build |
|---|---|---|---|---|
| `@h1bot/runtime` | PASS (0 warnings) | PASS | PASS: 140 pass / 0 fail, 25 files | PASS |
| `@h1bot/runtime-server` | PASS | PASS | PASS: 131 pass / 0 fail, 14 files | PASS |
| `@h1bot/desktop-app` | PASS | PASS | PASS: 287 pass / 0 fail, 36 files | PASS |
| root (`bun run check` = `lint` + `typecheck` + `test`, then `bun run build`) | PASS | PASS (all workspaces) | PASS (all workspaces) | PASS |

The runtime-server full suite timed out twice on the 100-iteration budget
acceptance test while other work was running on the machine; that test passes
14/14 in isolation and the full suite passed 131/0 on a clean rerun. No test or
assertion was changed for it. The first desktop run hit a vitest worker-start
timeout on `shell-window-chrome.test.ts` (35/35 files that did start passed); a
clean rerun passed 36/36 files and 287/287 tests, and the root run did the same.

### FB7 browser control and live view (branch `fb7-browser`, 2026-11-15)

Scope: the **browser half of X4** plus FB7. Computer use is not built, so `CHECKLIST.md` X4 stays
unticked and only FB7 is ticked. The feature is behind `browser-driver` and changes no existing
behaviour when the flag is off.

**Built.**

- `packages/automation/src/browser/` — `errors`, `profile`, `cdp`, `chrome`, `snapshot`, `gate`,
  `takeover`, `live`, `backend`, `page`, `cdp-backend`, `engine`, exported from
  `packages/automation/src/index.ts` (the barrel aliases `BrowserPage` to `BrowserBackendPage`
  because `execution.ts` already exports a string-union `BrowserAction`).
- `packages/runtime-server/src/browser.ts` — one engine per bot, status/open/act/screenshot/close/
  take-over/subscribe, with driver errors translated to 404/409. Routes in `server.ts`, lifecycle
  and flag resolution in `app.ts`, `browser` on `LocalServerHandle`.
- `apps/desktop` — `BrowserPanel.tsx` in the Browser tab, renderer types, HTTP/SSE bridge methods,
  four CSS classes.
- `docs/BROWSER-AUTOMATION.md`; `docs/MIGRATIONS.md` records that FB7 consumes **no** number.

**Isolation and driver.** One Chromium process and one profile directory per bot
(`<dataDir>/browser-profiles/<bot-id>`) launched with `--user-data-dir`; the user's default profile
is never touched. DevTools is a loopback socket on a random port read from `DevToolsActivePort`.
The engine drives an injectable `BrowserBackend`/`BrowserPage` seam; the real backend launches
Chrome/Edge/Chromium (`H1BOT_BROWSER_EXECUTABLE`/`CHROME_PATH` override) or nothing — no binary is
shipped or downloaded.

**No caller-supplied JavaScript.** Exactly one page script exists (the fixed snapshot reader); it
tags interactive elements with `data-h1bot-ref`. Actions address `e<number>` refs, never selectors,
and input is dispatched as real mouse/key events. The ref pattern is enforced in the page, the
server parser and the engine.

**Policy.** `classifyBrowserAction` refines the coarse tier3 `browser` rule: wait 0, scroll 1,
allow-listed navigate 1, other navigate 2, login/checkout/payment paths 3; click/type/press 2,
escalating to 3 for submit/password/sensitive labels, Enter and unknown refs; non-http(s) URLs,
embedded credentials and invalid URLs are tier4. A `deny` from `PermissionPort.check` wins; an
optional non-empty `allowedHosts` is a hard boundary enforced before any approval
(`browser_host_not_allowed`). Agents ask for tier2/3 through `requestApproval`; a person acting
during take-over is consent in person (tier2/3 allowed, tier4 still blocked). Audit records carry no
typed text and no query string.

**Take-over and live view.** `BrowserTakeoverController` holds one lease per session. While held,
agent actions fail `browser_takeover_active` (HTTP 409 from the service), screenshots and frames
still work, and only the holder can hand back. Frames are captured only while an SSE subscriber is
attached; nothing is written to disk or to a task event.

**Follow-up pass (same branch, 2026-11-15): the five requested proofs.**

- **Take-over proof** (`packages/runtime-server/test/browser.test.ts`, `FakeBackend`, 4 pass / 49
  expects). While a person holds the lease, agent `click`, `navigate`, `wait`, `type`, `press` and
  `scroll` all answer 409 `browser_takeover_active`; the page records no click or scroll and its URL
  never moves. `POST /api/browser/session` with a new URL returns the live view without navigating.
  `GET /api/browser/screenshot` still answers 200 `image/png`. `takeover/end` from a second id is 409
  `browser_takeover_not_held` and the lease stays held; the holder's hand-back then lets the same click
  (200, recorded) and navigate (200) through. The tier-3 bypass question was re-checked in the code:
  the only agent mutation path is `BrowserAutomationEngine.runAction`, which tests the lease before it
  classifies or dispatches anything, and `open()` on a live session only reads a snapshot.
- **Secret test** (`packages/runtime-server/test/browser-secret.test.ts`, opt-in real Chromium, 1 pass /
  24 expects). A local form has an ordinary field (tier2) and a password field (tier3). A
  password-shaped value typed through `POST /api/browser/act` reaches the page — proven without echo,
  because the page publishes a one-way digest of both values and the test computes the same digest —
  and appears in none of: `audit_events` rows (a started task guarantees the table is not empty), the
  bot event stream (which demonstrably carried `task.created`), the Browser live SSE frames (real PNG
  signatures, checked as wire base64 and as decoded bytes), or the server log lines (which do contain
  the policy decision line for the action). The action response itself is also free of the value.
- **Flag-off test** (`apps/desktop/test/workspace-browser.test.tsx`). With the driver off the rail,
  the thread and all four tabs render as before; the tab says "Browser control is off"; and
  `browserOpen`, `browserAct`, `browserBeginTakeover` and `subscribeBrowser` are never called.
- **Screenshots** (`docs/qa/screens/browser/`): `no-session.png`, `live-view.png`,
  `takeover-active.png`, `blocked-action-409.png` and `blocked-action-409.json`, captured by
  `bun docs/qa/browser-shots.ts` from the built renderer served by the real loopback server to a real
  Chromium. The script restates `Origin` for local-server requests the same way the packaged shell
  does (`docs/release/RELEASE.md`, "Same-origin UI"). Panels read: "PAGE ADDRESS / Open browser";
  "Live session · H1BOT DOCS — GETTING STARTED · Take over"; "You are in control / The bot cannot act
  on this page until you hand it back. / Hand back".
- **One honest gap.** The app has no surface that runs an *agent* browser action (a person takes over
  in the bot's own window instead), so there is no pixel state for "agent action refused". The refusal
  is captured where it happens: `blocked-action-409.png` is the live server's answer to an agent click
  rendered from the same origin, `blocked-action-409.json` is that body, and the take-over banner is
  the app's own statement of the state.

**Gates — PASS/FAIL, all run on this branch.**

| Gate | Command | Result |
|---|---|---|
| automation lint | `bun run --cwd packages/automation lint` | **PASS** exit 0, no warnings |
| automation typecheck | `bun run --cwd packages/automation typecheck` | **PASS** exit 0 |
| automation test | `bun run --cwd packages/automation test` | **PASS** 328 pass / 1 skip / 0 fail, 958 expects, 25 files |
| runtime-server lint | `bun run --cwd packages/runtime-server lint` | **PASS** exit 0, no warnings |
| runtime-server typecheck | `bun run --cwd packages/runtime-server typecheck` | **PASS** exit 0 |
| runtime-server test | `bun run --cwd packages/runtime-server test` | **PASS** 130 pass / 1 skip / 0 fail, 856 expects, 15 files (one earlier run flaked: an unrelated WP-H budget test hit its 5 s timeout under load; that file alone and the full suite then passed) |
| automation + server build | `bun run --cwd packages/{automation,runtime-server} build` | **PASS** exit 0 (tsc) |
| desktop lint | `bun run --cwd apps/desktop lint` | **PASS** exit 0, no warnings |
| desktop typecheck | `bun run --cwd apps/desktop typecheck` | **PASS** exit 0 |
| desktop test | `bun run --cwd apps/desktop test` | **PASS** 279/279 tests, 35/35 files |
| desktop build | `bun run --cwd apps/desktop build` | **PASS** exit 0 (renderer 384.47 kB JS / 43.28 kB CSS) |
| root check | `bun run check` | **PASS** exit 0 — lint, typecheck and every package's tests (design-tokens 4, contracts 83, notifier 44, harness-adapter 83/2 skip, automation 328/1 skip, web 98, safety 387, sandbox 27, api 121/1 skip, runtime 129, runtime-server 130/1 skip, desktop 279) |
| root build | `bun run build` | **PASS** exit 0 — 12/12 packages |
| take-over proof | `bun test packages/runtime-server/test/browser.test.ts` | **PASS** 4 pass / 0 fail, 49 expects |
| secret test | `H1BOT_BROWSER_E2E=1 bun test …/browser-secret.test.ts` | **PASS** 1 pass / 0 fail, 24 expects |
| flag-off desktop | `bunx vitest run test/workspace-browser.test.tsx` | **PASS** 5 pass / 0 fail |
| screenshots | `bun docs/qa/browser-shots.ts` | **PASS** four PNGs plus the recorded 409 body |
| real Chromium e2e | `H1BOT_BROWSER_E2E=1 bun test test/browser/real-browser.test.ts` | **PASS** 1 pass / 0 fail, 12 expects, 3.25 s |

The two skips in a normal run are the opt-in real-browser files when `H1BOT_BROWSER_E2E` is absent
(`packages/automation/test/browser/real-browser.test.ts`, `packages/runtime-server/test/browser-secret.test.ts`);
the runtime-server skip is the former. Nothing was deleted, renamed or skipped. The root `bun run check`
and `bun run build` ran here without an OOM and both exited 0, so the package-level gates are not a
substitute in this pass.

**Real-browser run.** A local `127.0.0.1` fixture in a throwaway profile verified snapshot, typing,
click, a >1 kB PNG screenshot, the take-over refusal and a navigation. The run needed a retry loop to
delete the profile: Chromium helpers can hold a file briefly after exit and Bun's `rmSync` retry
options were ineffective. No `chrome.exe` with a `h1bot-browser` profile was left running (checked
with `Win32_Process`).

**Not run / out of scope.** There is no Electron binary on this machine, so the packaged
Electron-hosted Chromium adapter (designed over `webContents.debugger`) is documented, not claimed.
Computer use, multiple tabs, downloads and file pickers are not implemented.

### Merge captain - four-PR round (#40, #38, #39, #41), 2026-11-15

A fresh clone from `main` at `ea869f5`; root and `packages/opencode-core` installs clean. Baseline on
clean `main` before any merge: lint 0, typecheck 0, test 0 (1667 pass / 0 fail / 3 skip), build 0; the
applied array ended at `0009_notifications`.

Merged in order, each rebased onto the latest `main`, gates run on the branch, CI checked on the exact
merged head (the only red accepted is `macOS universal .dmg`, which fails in 1 s on a bad runner label
on every branch):

| PR | Branch | Merge commit | lint | typecheck | test | build |
|---|---|---|---|---|---|---|
| #40 M1 | `s11-memory` | `3d9d0ea` | 0 | 0 | 0 (1696 pass / 0 fail / 3 skip) | 0 |
| #39 V1 | `s3-voice` | `a018ff7` | 0 | 0 | 0 (1742 pass / 0 fail / 3 skip) | 0 |
| #41 B1 | `fb7-browser` | `06f644a` | 0 | 0 | 0 (1788 pass / 0 fail / 5 skip) | 0 |

**P1 (#38, `fb9-connectors`) not merged.** Its head `c240f77` still named the migration `0012_ports`,
its array had no `0011_memory`, and its own `docs/MIGRATIONS.md` called the number "provisional until
M1 merges (rule 6)". That is this round's stop condition: a branch still claiming `0012` or an earlier
number, or not sitting after `0011_memory`, is reported rather than renumbered by the merge captain.
It needs the author's rename to `0013_ports` with the ledger row updated in the same commit.

**Migrations after this round.** The applied array ends `0009_notifications`, `0011_memory`. M1 wrote
`0011`; V1 and B1 consumed no number, and `docs/MIGRATIONS.md` records FB7's zero-number decision.
`0010_runbook_catalog` (R1) and `0012` (P1) remain reservations; the next free runtime number for a
new branch is `0013` once P1 takes `0012`.

**Conflict resolutions.** M1 needed none. V1 rebased over M1 with five union conflicts (`Icon.tsx`,
`mock-workspace.ts`, `types.ts`, `app.ts`, test `helpers.ts`), all keeping both sides. B1 rebased over
M1+V1 with seven (`CHECKLIST.md`, `SidePanel.tsx`, `types.ts`, `MIGRATIONS.md`, `PROGRESS.md` twice,
`app.ts` twice, test `helpers.ts` twice), all keeping both sides; `app.ts` ends with one `features?`
field plus `transcription?` and `browserBackend?`, and `CHECKLIST.md` keeps one FB7 row and one FB8
row, both ticked. No feature code was edited beyond conflict resolution.

**Lockfile.** No PR touches `bun.lock`. Regenerating it from scratch upgraded oxlint 1.91.0 to 1.93.0
plus several transitive packages, which would change the lint toolchain between baseline and merge, so
the merged tree keeps main's lock; `bun install` reports "no changes" on every branch.

**Test surface, every change.** All new coverage is additive: M1 added four files and one expected
migration name; V1 added four files and two optional test-server fields; B1 added eight files
(automation 5, runtime-server 2, desktop 1) and two optional test-server fields. Nothing was deleted,
renamed or skipped. Two desktop assertions changed wording, not strength: "No browser session yet"
became "Browser control is not wired", because the placeholder now states the honest flag-off state.
The two skips B1 adds are the opt-in real-Chromium suites, which run under `H1BOT_BROWSER_E2E=1` and
pass there. One desktop test in `workspace-browser.test.tsx` failed once under full-suite load
(assertion on the subscription callback) and passed 5/5 in isolation and in a clean full re-run; the
file was not changed.

**Checklist.** FB7 and FB8 are ticked; X4 stays unticked with "(browser half landed ...; computer use
still pending)"; D15 is ticked on V1's scripted chain evidence (injected audio -> transcription route
-> fake endpoint -> draft inserted, never sent) plus the ready/unauthorized/unsupported/unreachable
probe tests.

**Post-merge gates on `06f644a`.** `bun install` (no changes); `bun run lint` 0, `bun run typecheck`
0, `bun run test` 0 (1788 pass / 0 fail / 5 skip), `bun run build` 0; `bun install` in
`packages/opencode-core` 0 with its lock churn reverted. `bun run smoke:real` against the root `.env`:
15/15 PASS (`bound folder`, `approval asked once`, `parked when killed`, `stale lease taken over`,
`fresh approval after restart`, `approval asked once again`, `resumed step`, `done`, `executed once`,
`report.md in bound folder`, `no sandbox for bound bot`, `draft waits`, `draft command`,
`draft cancelled`, `logs clean`), elapsed 50.8 s, exit 0.

**Secrets.** `git ls-files` filtered for `.env|.sqlite|.db|.pem|secret|key` gives 45 matches, one more
than before the merge because B1 added `packages/runtime-server/test/browser-secret.test.ts`; no real
`.env`, `.sqlite`, `.db` or `.pem` is tracked (the four `.env.example` files are templates). The
approval signing key is still `approval.signingKey` in the OS credential store through `SecretsPort`,
not a file in the tree. No installer was built and no acceptance run was attempted in this round.

### S10 Run 7 — installed `main` `53434de`, 2026-11-16

Branch **`s10-7-installed-evidence`**, tested commit
**`53434debd77345fc1a66536616dae38a88728203`**. This is an independent installed-app
QA report for the run-5 regressions plus memory #40, voice #39 and browser #41,
**not product fixes or a release acceptance pass**. Run number stays **7**; the
existing evidence directory stays **`installed-6`**. Full outcomes and reproduction
are in [ACCEPTANCE.md](release/ACCEPTANCE.md#run-7--2026-11-16); all **56 retained
screenshots** and machine-readable receipts are indexed [here](qa/screens/installed-6/README.md).

**Artifacts, not filenames.** [`release-desktop.yml` CI run 43808580030](https://github.com/harshithKumar12/h1-bot/actions/runs/43808580030)
ran on the tested `main` commit with **channel `dev`**; Windows, macOS and publish
succeeded, but release attachment and download-host mirroring were **skipped**.
The installed CI Windows `.exe` is **169,124,319 bytes**, SHA-256
`91a46f22ba5f8c0b27ae81792f6e2d4415c465f7f7248be6724e6f524c7a3c59`, matching
the downloads artifact's manifest and `SHA256SUMS`; **NotSigned**, `/S` exit 0.
Live localhost checks use a **separate installed ON rebuild**, **170,536,556 bytes**,
SHA-256 `88773894f7f75394e449e1afc613cee8766d1befbb687d3cc4f945ecf7c9e12a`, also
**NotSigned**, `/S` exit 0. It has baked localhost URLs and the ON voice renderer,
so it is **not bit-identical CI acceptance**. Both were independently remeasured
unchanged at **18:02:58Z**; [artifact receipt](qa/screens/installed-6/artifacts.json).
macOS installed UI/signing/notarization were not tested on Windows.

**Real services and unchanged settings.** Real `apps/api` on `:8787`, persistent
PGlite/Postgres protocol (`pgdata-s10-7`, migrations 001–003) and local `apps/web`
production build on `:5174`; no memory store or mocked account/device/entitlement
routes. Saved model remains `openai-compatible` / `oc/deepseek-v4.1-flash-free`
through `http://127.0.0.1:20129/v1` → real 9router `:20128`. The proxy's scripted
audio fixture is not real speech recognition. No model/key/settings change was
used to bypass the failure, and no separate development runtime substitutes for
the packaged child.

**Definite failures.** At **16:08:51.391Z**, actual forwarded **HTTP 429** correlates
with `task_cd7ad0d2-4447-4291-83bf-9aca49ed1057`: **16 events**, two retryable
`harness_provider.free-limit` errors, **one attempt**, **zero tools**, absent unique
marker, yet terminal **Done**. [Matching screenshot](qa/screens/installed-6/failure-pending-kill.png)
shows that exact goal's Done strip; screenshot 18 is a different later `continue`
task, and 11–13 are uncontrolled attempts. [Correlation/events/status evidence](qa/screens/installed-6/429-correlation.json)
explicitly notes that raw provider headers/body were not retained. Expected:
budgeted backoff followed by a clear failed/paused state, **never false Done**.
The same task generated one bogus summary and one proposed workflow, preserved
as [defective actual learning](qa/screens/installed-6/429-generated-memory.json).
Installed memory export also **FAILS**: UI says exported, but Chrome reports
**`canceled`, 0/2,559 bytes, zero files**; a separate four-fixture API export is
not a successful installed UI download.

**Limited passes.** Website sign-up/sign-in, OS and typed pairing/re-pair without
409, trial entitlement/bot creation, revocation, generic wrong/used/SQL-expired
code refusal, offline semantics, temporary SQL-expired read-only six-task history,
saved/write-only-key settings and direct workspace relaunch passed. D1 automatically
recovered **PID 18216 → 8996**, port **64366 → 52944**, observed **44,557 ms**;
Retry separately recovered **PID 9028 → 21984**, port **60945**. Actual native
diagnostics saved **1,785 bytes** at **16:45:31.512Z**, copied byte-for-byte.
Labelled fixture-only memory opt-in/edit/search/workflow confirm-dismiss/restart,
confirmed delete **4 → 3**, forget-all **3 → 0** and per-bot OFF passed. Isolated
beta missing-model refused **409 `model_missing`**, disabled Send, **zero tasks**.
Genuine browser-driver OFF passed **OFF state only** (disabled/null, 404 open,
zero controls); orderly beta shell/runtime quit does not certify browser-session
cleanup because no session existed.

**Blocked, not inherited passes.** Saved-model 429 prevents controlled
approval/approve/kill/relaunch/resume/exactly-once and D2 settlement. Packaged
`RuntimeServer.childEnv()` drops browser/transcription flags/configuration:
browser-ON stays disabled, and transcription status is 404 `unknown_route`.
Browser navigation/live frames/takeover/409/hand-back/profile isolation/session
cleanup are blocked. Actual microphone capture returned **`NotAllowedError:
Permission denied`**; genuine recording/transcription/unsent draft and bad-key UI
are unproven. Both genuine renderer-OFF packaging attempts failed **`read
ECONNRESET`**; no OFF installer was produced/installed, no stale ON-as-OFF claim.
Global memory OFF is unavailable through packaged bootstrap; per-bot OFF still
has **five tabs**, not the original four.

**Secrecy and preservation.** [Timestamped read-only scan receipt](qa/screens/installed-6/secrecy-preservation.json)
covers actual secrets and encoded forms, logs/SQLite/WAL, all task events and API
exports, native diagnostics, changed docs/evidence and all 56 screenshot OCR
results, with positive/negative controls and zero matches. The original pairing
code screenshot is retained privately; its public image has an explicit opaque
redaction and [hash/geometry receipt](qa/screens/installed-6/screenshot-redactions.json).
Private state, passwords/codes/link, secret baselines and OCR text stay outside
the PR. Paired online trial workspace/settings/shared-secret fingerprints, six
tasks, original memory **eight/ON**, fixture memory **zero/OFF**, captured 429
memory, both old **`xx`** markers and the absent fresh 429 marker are preserved.
An intermittent **`secret_store_failed`** read at **17:06:26.749Z** is recorded,
not root-caused; later read-only/pairing preservation checks passed. Failed-driver
screens and uncontrolled crash attempts remain classified, not erased. No known
B1/5-second harness flake was chased; no fresh full-suite result is claimed.

**Checklist / publication boundary.** Only **Q8, D11, FB7, FB8 and FB10** change,
all **unticked**. D11 pairing subchecks passed, but its overall acceptance tick is
held. The report/evidence is a **docs-only change with no product fixes**; generated web
files, nested lockfile churn, `graft/`, private QA helpers and binaries are excluded.

### Merge captain - two-PR round (#42, #43), 2026-11-17

Fresh clone at `53434de`; root and `packages/opencode-core` installs clean. Only #42 and #43 were in
scope; #38, #37, #36, #35, #34 and #32 were left untouched, and `main` was never force-pushed.

Merged in order, each rebased onto the latest `main` first, with gates on the branch:

| PR | Branch | Merge commit | lint | typecheck | test | build |
|---|---|---|---|---|---|---|
| #42 | `fix/model-endpoint-errors` | `5728377` | 0 | 0 | 0 (1846 pass / 0 fail / 13 skip) | 0 |
| #43 | `s10-7-installed-evidence` | `892ea61` | docs only | docs only | docs only | docs only |

**#42 (`35bf217`) - false Done on endpoint errors.** The rebase was a no-op (the head already sat on
`53434de`) with no conflicts and no lockfile or package changes. Tests cover 401/403/402 (fatal
`model_endpoint_rejected` with `needsUser`), 429/5xx (retryable), timeouts and transport/internal
errors, and empty, whitespace, malformed, bare-success, missing/malformed `finish`, length,
tool-call, content-filter and wrong-step responses (terminal `failed`, `model_endpoint_invalid_response`).
Budget exhaustion (5 attempts, 4 `retry.scheduled`, `retry.exhausted` diagnostic) and the 2-invalid-response
cap never reach Done; a 429 followed by a valid reply recovers and honours `Retry-After`; retry events
carry no endpoint, key or body. The existing-test edits extend assertions (streamed steps and model-call
rows now need a real completion) and rename one test; no test was deleted, skipped or weakened. The
opt-in real-core e2e (`H1BOT_HARNESS_E2E=1`, the same gate the existing OpenAI-compatible file uses)
passes 10/10. CI `checks` SUCCESS; the only red is `macOS universal .dmg`, the known bad runner label.

**#43 (`8dab574`) - Run 7 docs and evidence.** Docs and evidence only: 56 PNG, 20 JSON, 5 TXT and one
README under `docs/qa/screens/installed-6/`, plus `CHECKLIST.md`, `docs/PROGRESS.md` and
`docs/release/ACCEPTANCE.md`; no source, tests or lockfiles, and the added text files scan clean for
secrets. It rebased onto `5728377` cleanly (`261d4f4`). The PR body asks for the PR to stay unmerged and
two of its sentences said so; the merge brief overrides that, so only those two publication-status
sentences now say the change carries docs/evidence and no product fixes. All committed evidence files
and every changed `CHECKLIST.md` row were re-checked byte-identical to the author's commit, and CI
`checks` passed in 2m45s.

**Run 7 remains historical.** The merged tree records Run 7 as **FAILED / BLOCKED** for installed `main`
`53434de`, keeps Q8, D11, FB7, FB8 and FB10 unticked, and leaves the false-Done, bogus-learning,
memory-export, browser-ON and voice evidence as captured. #42's fix has **not** been retested by any
installed acceptance run, and this report does not claim otherwise.

**Post-merge gates on `892ea61`.** Root and `packages/opencode-core` installs exit 0 (no dependency
changes; the core lockfile's LF/CRLF churn was reverted); lint 0; typecheck 0; build 0 (generated web
files reverted); `bun run smoke:real` PASS 15/15 in 23.7 s. The parallel root `bun run test` exited 1
three times on the same known WP-H budget test hitting its 5 s limit under load (5637.97 ms, 5081.00 ms,
5594.77 ms); that test passes alone in 0.9-1.1 s (3/3), `packages/runtime-server` alone is 155 pass /
1 skip / 0 fail, the same flake is already recorded in the four-PR round above, and #42 does not touch
that test's 99-tool-call path. Running every package sequentially is green: 1846 pass / 0 fail /
13 skip (design-tokens 4, contracts 83, notifier 44, harness-adapter 117+10 skip, automation 328+1 skip,
web 98, safety 387, sandbox 27, api 121+1 skip, runtime 156, runtime-server 155+1 skip, desktop 326).

**Hygiene.** No secrets, installers or acceptance runs; no force-push of `main`; lockfiles preserved;
no tests deleted or weakened.

### S10 Run 8 - installed `main` `3b51853`, 2026-11-17

Docs and evidence only, on unmerged `s10-8-installed-evidence`, based on
`3b5185395113f32952591e23ca7c987752533d2f`. No product code or fixes. The report is
[`ACCEPTANCE.md` § Run 8](release/ACCEPTANCE.md#run-8--2026-11-17); evidence is in
[`docs/qa/screens/installed-8/`](qa/screens/installed-8/README.md).

**Artifacts.** CI run `44023292040` succeeded on the tested commit (windows, macOS,
publish). It produced a **169,125,538-byte**, **NotSigned** Windows installer,
SHA-256 `5158e8a1…493051`, matching its manifest and checksums; `/S` exited 0.
Publish skipped the tagged-release attach and download-host mirror. Live results
used a separate localhost-URL ON rebuild: **170,537,185 bytes**, **NotSigned**,
SHA-256 `10bcdb7d…f38516`. Both renderer-OFF packaging attempts failed
`read ECONNRESET`, so no OFF installer exists. macOS was not installed here.

**Environment.** Real `apps/api` on `:8787` with the Postgres-protocol store on
`:5433`; local production website on `:5174`; disposable profile
`%APPDATA%\ai.h1bot.desktop` selected with `H1BOT_CHANNEL=prod`; original
`ai.h1bot.desktop.dev` compared read-only. Model/device/approval secrets are shared
in the OS store, so profile selection does not isolate them.

**Model errors after #42 - seven PASS, timeout row FAIL.** 401/402/403 ended
`failed` (`model_endpoint_rejected`, `needsUser`, 1 request); 429/503 exhausted
three attempts with two retries; empty/malformed ended `failed` after two
requests. Those seven rows had zero tool calls/results, no Done event, no marker
and **4 → 4** memory entries. The hung-endpoint task was also safe (`failed`, 3
requests, 2 retries, zero tools, no marker, memory **6 → 6**) but its row **FAILS**
because the terminal reason was `model_endpoint_transport` ("could not be
reached"), not a timeout-specific reason. `429-then-ok` waited the scripted 1,000
ms `Retry-After`, executed one tool and reached Done. `ok-tool` and
`429-then-ok` controls added two entries each.

**Checkpoint and approval.** Checkpoint task `task_fbdecca7-14ac-4237-be76-e230ab37259e`
PASS: approved append ran once, marker exactly `x`, 2/2 todos, one tool result, PID
**4132 → 1688**, settings identical. Clean pending task
`task_65ce5240-746c-4967-b41d-010032e56073` PASS: 13/13 assertions, click
**14:37:12.059Z** → resolve **14:37:12.124Z**, 2 requests, marker exactly `x`. A 45 s
idle probe did not resolve. After a full restart the approvals endpoint dropped the
row and the UI offered `Resume task`; resume produced a fresh approval and one
append, but the decision's attribution is unproven, so it is an observation only.

**Rejection - FAIL.** Task `task_1894a40d-7619-46d5-81de-98560142e545` recorded the
rejection at **14:38:08.618Z** and failed with no marker, but then issued another
`step.start`, `tool.call` and `approval.request`, leaving
`apr_1f8f8167-19fd-4b64-9b26-1e9b3ab1afcb` open (to **15:08:08.783Z**) while the
conversation hides it. A post-expiry read-only probe found it filtered from the
global open list but still `outcome:null`/`expired:false` in the task-scoped row
with no `approval.expired` event, so it is not durably settled.

**Memory.** Successful tasks generate summary/workflow entries and per-bot opt-out
stops injection while preserving **4 → 4** entries; restoring opt-in injects memory
and grows **4 → 6**, retaining all originals. The **actual installed UI export
FAILS**: API 200 with 3,410 bytes, but Chromium `canceled`, `receivedBytes:0`, zero
files. Genuine global OFF is **BLOCKED** at
`packages/runtime-server/src/app.ts:321` (`features: options.features ?? { memory: true }`);
per-bot OFF is not substituted.

**Browser / voice / OFF.** Browser ON stays `enabled:false` with open
`404 browser_disabled`; no navigation, frames, takeover, isolation or cleanup.
Transcription status is `404 unknown_route`; real `getUserMedia({audio:true})` is
`NotAllowedError: Permission denied`; no genuine draft or renderer-OFF installer.
The packaging seam remains `RuntimeServer.childEnv()`
(`apps/desktop/src/shell/runtime-server.ts:109-149,545-591`).

**Preservation / secrecy.** Original settings, six tasks, three bots, all eight
memory rows and the historical `xx` markers are unchanged; model-key, approval-key
and refresh-token fingerprints match. The shared `device.token` fingerprint
**differs**, so preservation is **FAIL** and G6 is abandoned; no credential was
overwritten. Fresh-device pairing is therefore **BLOCKED**. Every failed-driver
capture is retained, including two contaminated pending attempts (never counted),
minimised-window input drops and the endpoint outage.

**Checklist.** Q8, D11, FB7, FB8 and FB10 remain **unticked**; only those five rows
change. The evidence-only PR is opened unmerged; no product acceptance is claimed.
