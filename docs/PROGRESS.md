# H1BOT Progress

Each session edits only its own row and its own notes block. Status: not started, in progress, blocked, done.

| Session | Area | Wave | Branch | Status | Last update | Notes |
|---|---|---|---|---|---|---|
| S0 | Vendor OpenCode, rename, docs, contracts | 0 | s0-foundation | done | 2026-11-03 | Vendored `opencode@ce8ca308`, renamed to `@h1bot/*`, phone-home off; contracts and tokens frozen; wave 1 unblocked |
| S1 | Website | 1 | s1-web | not started | | |
| S2 | Control-plane API | 1 | s2-api | not started | | |
| S3 | Desktop UI and animation | 1 | s3-desktop-ui | not started | | |
| S4 | Durable runtime | 1 | s4-runtime | not started | | |
| S5 | Harness adapter and DeepSeek | 1 | s5-harness | not started | | |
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
### S5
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
