# Release Candidate — S10 QA

**Branch:** `s10-qa`
**Head:** `cfaea8a` (re-measured 2026-11-07)
**Date:** 2026-11-07
**Test runner:** Windows 11 x64, Bun 1.4.4

---

## QA verdict

**Pass, with one packaging blocker.** Every Q1–Q7 item is exercised end to end at the
runtime / HTTP layer; all suite runs green; the Windows installer builds but is
**unsigned** (no code-signing certificate on this host); the credential-store smoke
test passes 15/15 on a real machine. The packaged app still cannot run a task — see
"Release blocker not fixed by S10" below.

---

## Q1 — Kill-the-app resume

**Test:** `qa/q1-resume.test.ts`

A child process starts the local server, runs one step, then receives `SIGKILL` mid-step. The server restarts with `autoResume:true`. The test verifies that the step is re-driven from the last checkpoint, the todo list is consistent, the task completes, and no tool call is duplicated.

```
1 pass | 16 expect() calls | Q1 kill-the-app resume
```

Key assertion: the crash-run's `step.id` must not appear in the journal twice after resume.

---

## Q2 — Approval bypass attempts

**Tests:** `qa/q2-approval-bypass.test.ts`

Two legs:

- **Durable runtime over HTTP:** `LocalApiClient` calls `/api/tasks/<id>/approve` with a bearer token. Attempts to approve without a valid token, with a token for a different account, with a replayed code and with `Origin: null` all return 401/403 and are not recorded as approved in the runtime database.

- **Executor and permission engine:** `ApprovalGate` is exercised with a `FakePermission` that always returns `'deny'`, and the runtime's own `PermissionEngine` is called directly. All bypass paths (bad token, expired code, replay, missing signature, `Origin: null`) are refused; only a valid, non-expired, un-replayed code from the correct session resolves the gate.

```
11 pass | 76 expect() calls | Q2 approval bypass — durable runtime + executor + permission engine
```

---

## Q3 — Secret leak scan

**Test:** `qa/q3-secret-leak.test.ts`

For each of the four sources (runtime logs, runtime database, server logs, server database), the test plants a real API key, runs a task that would surface it, then asserts:

- The key never appears in any log file or SQLite blob in plaintext.
- The key is absent from the durable event table.
- The redaction pattern is applied before persistence.

Also verifies that redaction is applied to both `console.log` output and the `bun:sqlite` `Bun.write` path.

```
5 pass | 48 expect() calls | Q3 secret leaks — runtime and server
```

**Fix found:** secrets added at runtime were not registered with the shared
`Redactor` until the next restart, so a key saved through the settings endpoint
could surface in the very next event, approval or error. Fixed in commit
`286b23c` (`fix(runtime-server): register every stored secret with the redactor`):
the secrets endpoint now calls `redactor.registerSecret(key, value)` and
`runtime.rememberSecret(key, value)`, so the value is scrubbed without a restart.
Covered by the second case in `qa/q3-secret-leak.test.ts` ("a secret saved at
runtime is scrubbed immediately, without a restart").

---

## Q4 — Expiry and plan limits

**Test:** `qa/q4-expiry-plan-limits.test.ts`

Clock-driven entitlement tests covering:

- **Trial expiry:** `effectiveStatus` transitions from `trial` to `expired` at the millisecond. `canStartTask` returns false; existing tasks are allowed to finish.
- **Bot limit enforcement:** `canStartBot` returns false when `botsUsed >= botLimit`. The trial bot limit is 2.
- **Read paths stay 200:** `GET /api/entitlement` and `GET /api/account` remain accessible after expiry for account management.

Device limits (`device_limit_reached`) are **not** in the Q4 suite — they are covered by
`apps/api/test/device.test.ts` (owner S2), not by S10.

```
3 pass | 42 expect() calls | Q4 expiry and plan limits
```

---

## Q5 — Local API attacks

**Test:** `qa/q5-local-api-attack.test.ts`

136 expects across three categories:

**Origin checks:** `Origin: null` → 403 (`invalid_origin`, "Requests from opaque origins are not allowed"); `file://` → allowed only when `allowFileOrigin` is on, which `H1BOT_ALLOW_FILE_ORIGIN` defaults to `true` (the packaged renderer loads from disk); `https://evil.com` → 403 unless in `allowedOrigins`; a bare `http://127.0.0.1` without the port is refused.

**Token checks:** Missing token → 401; nonsense token → 401; expired token → 401; token for wrong account → 403.

**Browser access:** the guard runs host → origin → `Sec-Fetch-*` metadata checks before any body is read. A browser request that declares `Sec-Fetch-Site` but no `Origin` is refused; a request with neither is treated as a native client (the app process), which is the only path allowed without an origin. Duplicate `Origin` headers are rejected.

---

## Q6 — Migration upgrade and rollback

**Tests:** `qa/q6-migrations.test.ts`

Two legs:

**Runtime (SQLite on Bun):**

- Upgrades a real v1-only SQLite file through all migrations.
- Verifies `VACUUM INTO` creates a sidecar backup before the first migration.
- Restores from backup: the DB returns to its pre-migration state.
- Refuses tampered migrations (version number changed, checksum mismatch, file truncated).
- Refuses reordered migrations (gap in version sequence).
- Refuses future migrations (higher schema version than runtime knows).
- On a failing migration, the transaction is rolled back: no partial schema is persisted.

**API (Postgres on PGlite):**

- Applies every migration in sequence, idempotently.
- Missing a migration in the middle: the next one is refused.
- Back-filled a skipped migration number: applied cleanly.
- Edited a completed migration file: refused with the checksum mismatch.
- Deleted a completed migration file: refused.
- Failed migration: transaction rolled back, no partial schema.

```
7 pass | 81 expect() calls | Q6 migration upgrade and rollback
```

Runtime "rollback" = restore the pre-migration backup. apps/api has no code rollback by design; DB restore is the rollback path.

---

## Q7 — Full journey: website to first completed task

**Test:** `qa/q7-journey.test.ts`

One long test leg, real browser (Chromium), real API, real desktop client:

1. Chromium navigates to the built website, signs up, starts a trial (session stored in `sessionStorage`).
2. Navigates to `/#/download`, follows the control plane's signed, expiring installer link (`https://downloads.h1bot.local/files/...`) — this is the A9 download URL signature, not a code-signing certificate.
3. A `ScriptedHarness` + injected `StepRunner` starts the local server using the same session token.
4. Desktop fetches the entitlement, creates a bot and a task with two todos.
5. Desktop generates a pairing code; Chromium approves it at `/device/<code>`.
6. Desktop reads the account back; confirms the device count is 1.
7. `POST /api/tasks/<id>/start` — both todos complete, the task reaches `done`.
8. Journal confirms `write_file` was called once per todo (through the real permission + ledger seam).
9. Event stream confirms `task.done`, `agent.message` and two `tool.result` events.
10. Bootstrap confirms the bot is idle, the task is done, the website URL and pairing URL are correct.
11. Chromium navigates back to the account page; the device appears.
12. Session token never appears in a URL, log or browser console.

**Fix applied:** The scripted harness `stream()` was not called in the custom `StepRunner`, so `agent.message` never reached the durable event log. Fixed by calling `harnessPort.stream(run.runId, (event) => context.forward(...))` before `callTool` and `harnessPort.stop(run.runId)` after.

```
1 pass | 39 expect() calls | Q7 website to first completed task [5.49s]
```

Site build: Vite 8.3.6, renderer 324 kB JS / 41.64 kB CSS / 0.50 kB HTML.

---

## P14 — Credential store smoke test

**Script:** `qa/keychain-smoke.ts` (manual, not in `bun test`)

Runs the production `createOsSecrets()` against the real OS store (no test double):

```
backend: windows-credential-manager
PASS the platform has a real credential store
PASS set() is accepted by the OS store
PASS get() returns the exact value
PASS has() reports the key
PASS list() includes the key
PASS the OS sees the item, not a file
PASS set() overwrites in place
PASS the old value is gone
PASS the key appears once in list()
PASS a hostile pasted value round-trips exactly
PASS delete() removes the value
PASS has() is false after delete
PASS list() no longer includes the key
PASS the OS no longer holds the item
PASS unsupported platforms are refused, not downgraded
all checks passed
```

**Bug found:** `packages/safety/src/secrets/windows.ts` silently failed every credential operation on a real Windows machine. The PowerShell script used a multi-line here-string (`@"..."@`) which `powershell -Command -` (stdin mode) parses line by line, silently discarding everything after `"@`. Result: every `set`, `get`, `delete` and `list` call returned empty stdout and threw `secret_store_failed`.

Fix: send the script via `-EncodedCommand` (base64 UTF-16LE) and read the JSON request from stdin via `[Console]::In.ReadToEnd()`. No secret enters argv. Unit test updated to verify the script shape and reject here-string syntax.

Commit: `95383a8 fix(safety): make the Windows credential store work on real machines`

---

## Test summary

| Suite | Files | Pass | Fail | Expects | Time |
|---|---|---|---|---|---|
| `qa/` | 8 | 44 | 0 | 450 | 16.7 s |
| `packages/safety/` | 11 | 251 | 0 | 812 | 2.8 s |

Per-file (`qa/`), re-measured 2026-11-07:

| File | Pass | Expects |
|---|---|---|
| `q1-resume.test.ts` | 1 | 16 |
| `q2-approval-bypass.test.ts` | 11 | 76 |
| `q3-secret-leak.test.ts` | 5 | 48 |
| `q4-expiry-plan-limits.test.ts` | 3 | 42 |
| `q5-local-api-attack.test.ts` | 3 | 136 |
| `q6-migrations.test.ts` | 7 | 81 |
| `q7-journey.test.ts` | 1 | 39 |
| `checklist-audit.test.ts` | 13 | 12 |

**`qa/keychain-smoke.ts`:** 15/15 checks pass on real Windows Credential Manager.
**Lint:** `bun x oxlint qa` — exit 0
**Typecheck:** `bun x tsc -p qa/tsconfig.json` — exit 0

---

## Installer

| File | Size | Platform | Notes |
|---|---|---|---|
| `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` | 115.9 MiB (121,542,126 B) | Windows x64 | NSIS, **unsigned**, `.blockmap` present |

Built locally with:

```
bun run --cwd apps/desktop package:win
# = bun run build && bunx electron-builder --win --x64 --publish never --config electron-builder.config.ts
```

If electron-builder cannot reach GitHub to download its own Electron copy
(`RequestError: read ECONNRESET`), build from the Electron already installed in
`node_modules` — note the long `--config.` form, `-c.` is misparsed:

```
bunx electron-builder --win --x64 --publish never \
  --config electron-builder.config.ts \
  --config.electronDist=D:/h1bot-s10-qa/apps/desktop/node_modules/electron/dist
```

`Get-AuthenticodeSignature` on the artifact reports `NotSigned`. `CSC_LINK` /
`CSC_KEY_PASSWORD` were not set, so electron-builder ran its signing step without a
certificate and produced an unsigned installer. A real signature requires those two
environment variables (see `docs/release/RELEASE.md`); CI supplies them from
`WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD`.

No macOS host available. CI `.github/workflows/release-desktop.yml` (job `macos`,
`runs-on: macos-14`) covers K2 (`.dmg`) independently.

---

## Release blocker not fixed by S10

The packaged shell (`apps/desktop/src/shell/main.mjs`) does **not** start the local
runtime server and never sets `globalThis.__H1BOT_LOCAL_SERVER__`, which
`apps/desktop/src/renderer/main.tsx` reads. Without it the renderer falls back to
`createDesktopDeps()` — the **mock workspace**.

So the installed `.exe` exercises the real shell (window, motion, three-pane layout,
shortcuts, settings, `h1bot://` handler, update plumbing) but **sign-in, task
execution and kill-resume do not work in the packaged build**. QA proved those
behaviours at the runtime/HTTP layer (Q1–Q7), not through the packaged hand-off.

Documented in `docs/release/ACCEPTANCE.md` §0; the fix is packaging work (bundle
and spawn the runtime server from the main process) and is the top gate before a
shippable installer.

---

## Decisions and notes

| Decision | Reason |
|---|---|
| Q7: `harnessPort.stream()` called before `callTool` | Production `HarnessStepRunner` streams events before tools; Q7's custom runner must do the same so `agent.message` reaches the durable log. |
| Q7: site served same-origin with `/api` proxy | `VITE_API_BASE_URL=/api` is baked at build time; no CORS config in apps/api. |
| Q7: `h1bot://app` always in `allowedOrigins` | Enables the deep-link hand-off; this is intentional. |
| Q7: `file://` origin allowed | Desktop renderer loads from disk; `H1BOT_ALLOW_FILE_ORIGIN` defaults true. |
| Q6: backup restore = rollback | apps/api has no code rollback by design; DB restore is the documented rollback path. |
| Q4: read paths stay 200 after expiry | Account management must remain accessible; `canStartBot`/`canStartTask` gate the write paths. |
| P14: `-EncodedCommand` + stdin | `powershell -Command -` drops multi-line blocks silently; `-EncodedCommand` is the only reliable delivery method. |
| `qa/` outside workspace | Not a workspace member; runs with `bun test qa/...`; imports package public entrypoints by relative path. |
| No `H1BOT_HARNESS_E2E` in Q7 | The `ScriptedHarness` replaces the model, not the harness; no provider key needed. |
