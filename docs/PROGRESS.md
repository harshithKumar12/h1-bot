# H1BOT Progress

Each session edits only its own row and its own notes block. Status: not started, in progress, blocked, done.

| Session | Area | Wave | Branch | Status | Last update | Notes |
|---|---|---|---|---|---|---|
| S0 | Vendor OpenCode, rename, docs, contracts | 0 | s0-foundation | done | 2026-11-03 | Vendored `opencode@ce8ca308`, renamed to `@h1bot/*`, phone-home off; contracts and tokens frozen; wave 1 unblocked |
| S1 | Website | 1 | s1-web | not started | | |
| S2 | Control-plane API | 1 | s2-api | not started | | |
| S3 | Desktop UI and animation | 1 | s3-desktop-ui | not started | | |
| S4 | Durable runtime | 1 | s4-runtime | done | 2026-11-04 | `packages/runtime` complete: SQLite store, state machine, checkpoints/recovery, retries, timeouts, cancellation, idempotency, leases, revert, migrations; 43 tests green incl. crash injection |
| S5 | Harness adapter and DeepSeek | 1 | s5-harness | done | 2026-11-04 | Adapter over the vendored core; DeepSeek V4.1 Flash; streaming, gated tool calls, provider registry. One S0 follow-up: pty rename in `process-daemon/npm` |
| S6 | Safety, secrets, local API guard | 1 | s6-safety | in progress | 2026-11-05 | P1–P15 ticked; R10 workspace side done (wiring waits on S4); PR open, not merged |
| S7 | Local server, integration, observability | 2 | s7-integration | not started | | |
| S8 | Automation, MCP, templates, triggers | 2 | s8-automation | not started | | |
| S9 | Packaging, installers, auth deep link | 2 | s9-release | not started | | |
| S10 | QA, security review, release candidate | 3 | s10-qa | not started | | |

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
### S2
### S3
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
- Migrations (`src/migrations.ts`): two real forward-only migrations, checksummed
  prefix validation, `VACUUM INTO` backup before upgrading an existing database, an
  integrity/table/`user_version` `verify()`, and a refusal to migrate when the
  backup is missing or the history is newer/tampered (R14).
- Tests: 43 Bun tests in 9 files (`state`, `bots`, `runner`, `lease`, `revert`,
  `migrations`, `tool`, `crash`, `smoke`). `test/crash.test.ts` spawns a real child
  process that kills itself with SIGKILL mid-step after committing a tool effect; the
  parent proves resumption from the checkpoint, `attempts = 2` on the second step,
  no replay of the effect, and the first todo is not re-run. The `tool` tests cover
  cached idempotent results, deny-without-harness-call, the ask/approve path, and
  secret redaction of stored step errors.
- Verified on this box: `bun run typecheck` clean, `bun x oxlint src test` clean,
  `bun test` 43 pass / 0 fail. Root `bun run check` was not run: the package only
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
### S8
### S9
### S10
