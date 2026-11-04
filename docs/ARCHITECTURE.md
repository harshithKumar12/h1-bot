# H1BOT Architecture (v0.0.0)

## 1. Two planes
```
CONTROL PLANE (public website + API)         EXECUTION PLANE (user's machine)
  apps/web      landing, downloads, account     apps/desktop   window, UI, open/close animation
  apps/api      accounts, trial, licensing,     packages/runtime-server  local API (loopback only)
                payments, device pairing        packages/runtime         durable runner + SQLite
  Postgres                                      packages/harness-adapter thin adapter -> vendored OpenCode
                                                packages/safety          permissions, workspace, secrets
                                                packages/automation      triggers, workflows (paid)
                                                MCP tools, model APIs (user's key)
                                                Optional cloud VM (affiliated providers)
```
Rule: the website never executes tasks. The desktop talks to the control plane only for auth, device pairing and entitlements.

## 2. Repository layout (owners in brackets)
```
h1bot/
  apps/web/                 [S1]  website
  apps/api/                 [S2]  control-plane API (Postgres)
  apps/desktop/             [S3, shell by S9]  desktop app
  packages/contracts/       [S0, frozen]  shared types, event schema, OpenAPI, SQLite schema names
  packages/design-tokens/   [S0]  design tokens extracted from docs/design.md
  packages/runtime/         [S4]  durable runner
  packages/harness-adapter/ [S5]  adapter over vendored OpenCode + model provider
  packages/safety/          [S6]  permission engine, bounded workspace, secrets, local API guard
  packages/runtime-server/  [S7]  local loopback server wiring UI <-> runtime <-> harness
  packages/automation/      [S8]  automation manager, MCP, templates, triggers
  packages/opencode-core/   [S0]  vendored harness (renamed h1bot-*; patch list in docs/VENDORING.md)
  docs/                     [S0]  ARCHITECTURE, PRD, PROGRESS, VENDORING, design.md
```
Exact vendored package names are `@h1bot/*`: 23 packages, listed in `docs/VENDORING.md` §2.
`packages/opencode-core/` is a self-contained bun workspace with its own lockfile; it is
not a member of the root workspace. `packages/harness-adapter` is the only H1BOT package
allowed to import its internals.

## 3. Key components
- **Durable runner (S4):** task state machine (queued, running, waiting_approval, paused, failed, cancelled, done), per-step checkpoints, restart recovery, retries with caps, timeouts, cancellation, idempotency keys, duplicate prevention, error classification, revert from checkpoints, todo-list driver. State in local SQLite.
- **Harness adapter (S5):** the only code allowed to import vendored OpenCode internals. Exposes `HarnessPort` from contracts: start step, stream events, call tools, stop. First provider path is DeepSeek V4.1 Flash via an OpenAI-compatible endpoint; the user's key is fetched through `SecretsPort`.
- **Safety (S6):** permission levels, permission engine in front of every tool call, bounded workspace, human-approval gate, secret store (Windows Credential Manager; macOS Keychain for .dmg), local API guard (per-launch token, host allow-list, origin validation, fetch-metadata checks, CSP, frame protection).
- **Local server (S7):** loopback-only HTTP/SSE API for the desktop UI; single-instance lock, lease ownership, stale-process recovery; event history, diagnostics.
- **Automation manager (S8, paid):** triggers (scheduled, webhooks, events, manual) -> workflows (conditions, actions, branches, loops) -> agents (planning, reasoning, delegation, tool use) -> execution engine (browser, computer, APIs/MCP) -> durable runner -> permission engine -> human approval.
- **Control-plane API (S2):** account, device, entitlement, logout, billing-webhook endpoints; Postgres; trial 10 days; plans Free (2 bots), Monthly 299 (10 bots), Yearly 2599 (50 bots).

## 4. Contracts (frozen after S0)
`packages/contracts` holds: `HarnessPort`, `RuntimePort`, `SecretsPort`, `PermissionPort`, event envelope (`id, taskId, botId, seq, type, ts, payload`), task-state enum, error classes, entitlement shape, OpenAPI for apps/api, SQLite table names. Sessions never edit it; they file requests in `docs/CONTRACT-REQUESTS.md`.

## 5. Data
- Server: Postgres (accounts, devices, entitlements, subscriptions, webhook events).
- Desktop: SQLite (bots, tasks, steps, checkpoints, events, approvals, settings). Migrations are forward-only, with a backup before each migration.
- Secrets: OS credential store only. Never in SQLite, logs, events or crash reports.

## 6. Security baseline
Loopback bind only; per-launch token on every local request; host allow-list; origin and fetch-metadata checks; CSP and frame protection; single-instance lock; lease ownership; no phone-home from vendored code.