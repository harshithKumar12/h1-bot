# H1BOT Parallel Session Plan and Prompts

## 1. Model and harness answer
- **Harness:** use the OpenCode harness (vendored, renamed h1bot). It is model-agnostic. I know of no separate "DeepSeek harness"; DeepSeek is a model you plug into the harness.
- **Model:** DeepSeek V4.1 Flash is a good first provider path: 1M-token context, tool calling, reasoning modes, vision input, low price. Cautions: some hosts enforce `parallel_tool_calls: false` and some don't enforce strict JSON schemas, so S5 must test long tool loops and keep the provider switch point open.
- **Not the OpenCode desktop app:** vendor the harness and desktop code as the base, but H1BOT's own runtime (durable runner, safety, local server) sits around it. The adapter is the only code that touches OpenCode internals.

## 2. How many sessions
**11 sessions in total, never more than 6 running at once.**

| Wave | Sessions (parallel) | Starts when |
|---|---|---|
| 0 | S0 Foundation and vendoring (1 session, alone) | now |
| 1 | S1 Web, S2 API, S3 Desktop UI, S4 Runtime, S5 Harness, S6 Safety (6 at once) | S0 merged to main |
| 2 | S7 Integration, S8 Automation, S9 Release (3 at once) | Wave 1 merged |
| 3 | S10 QA and release candidate (1 session) | Wave 2 merged |

If you can only run 3 at a time: pair S1+S2+S3 first, then S4+S5+S6.

## 3. Rules every session follows (paste at the top of each prompt)
```
SHARED RULES
- Repo: h1bot monorepo. Read docs/ARCHITECTURE.md, docs/PRD.md, CHECKLIST.md, docs/design.md first.
- Work only in a git worktree on your own branch. Edit only the directories your session owns.
- packages/contracts is frozen. Never edit it. If you need a change, append a request to docs/CONTRACT-REQUESTS.md and use a local mock meanwhile.
- Never edit root config (package.json, turbo.json, tsconfig). Add dependencies only in your own package.
- Code against the ports in packages/contracts, using mocks for sessions that are not merged yet.
- Never log or store an API key. Secrets go through SecretsPort only.
- Write tests for everything you build. Run the build and tests before you commit.
- When you finish an item, tick it in CHECKLIST.md (your item IDs only) and update your own row and notes block in docs/PROGRESS.md.
- Commit small and often. Do not merge to main; open a PR from your branch.
- Do not invent features outside CHECKLIST.md. If a requirement is unclear, record the question in docs/PROGRESS.md under your notes and continue with the safest assumption.
```

## 4. Setup after S0 is merged (WSL)
```
cd h1bot
for s in s1-web s2-api s3-desktop-ui s4-runtime s5-harness s6-safety; do git worktree add ../h1bot-$s -b $s; done
```
Open one Claude Code session per worktree folder. Wave 2 and 3 worktrees are created the same way after the previous wave merges. Merge order for Wave 1: S6, S5, S4, S2, S1, S3.

---

## S0: Foundation (run alone, first)
```
You are S0, the foundation session for H1BOT. Goal: turn upstream OpenCode into the h1bot base repo.

1. Run scripts/vendor-opencode.sh to get the upstream snapshot (MIT, anomalyco/opencode, branch dev). Keep LICENSE and vendor/UPSTREAM.md with the commit SHA.
2. Inspect upstream: list packages/, read each package.json, map the dependency graph. Keep only what H1BOT needs: the agent core (sessions, tools, providers, server), SDK, plugin API, and the desktop app and UI packages. Remove the rest (cloud console, marketing web, enterprise, infra, SST, Slack, Salesforce, Nix, translated READMEs, upstream CI). Record every keep and drop decision in docs/VENDORING.md.
3. Rename everything to h1bot: package names and scopes (@h1bot/*), binaries, env var prefixes, config directories, display strings, desktop app id and name. Do not rename inside LICENSE or vendor/UPSTREAM.md, and keep an attribution line "Based on OpenCode (MIT)" in README and NOTICE. Do the rename with a script, not blind find-replace, and exclude lockfiles. Set every package.json version to 0.0.0. Regenerate lockfiles. The build and the existing tests must pass.
4. Disable upstream phone-home: telemetry, share links, update checks, remote config. Keep model catalog usage working offline if possible. List each patch in docs/VENDORING.md.
5. Create the monorepo layout from docs/ARCHITECTURE.md: apps/web, apps/api, apps/desktop (or reuse the vendored desktop package; keep its framework), packages/contracts, runtime, harness-adapter, safety, runtime-server, automation. Each gets a package.json at 0.0.0, a README stating its owner session, and a stub index.
6. Build packages/contracts: HarnessPort, RuntimePort, SecretsPort, PermissionPort, EntitlementPort; event envelope (id, taskId, botId, seq, type, ts, payload); task-state enum and legal transitions; error classes (retryable, needs_approval, fatal); entitlement shape; OpenAPI for apps/api (account, device, entitlement, logout, billing-webhook, downloads); SQLite and Postgres table names. Add in-memory mock implementations for every port so other sessions can work without each other.
7. Place docs: copy ARCHITECTURE.md, PRD.md, PROGRESS.md from the kit into docs/, put design.md at docs/design.md, put the logo in assets/brand, and extract design tokens (colors, type, spacing) from design.md into packages/design-tokens.
8. Add root scripts (build, test, lint, typecheck per package), an OWNERSHIP.md mapping directories to sessions, and docs/CONTRACT-REQUESTS.md (empty template).
9. Tick F1 to F9 in CHECKLIST.md, update PROGRESS.md, commit, and stop. Do not build features.
```

## S1: Website
```
[Paste SHARED RULES] You are S1. You own apps/web only.
Build the public website in the theme from docs/design.md using the logo in assets/brand: main landing page and sub pages (features, pricing, download, docs, account), .dmg and .exe download buttons with OS detection, a post-download landing page, sign-up, login, trial start, plan and billing pages, and the device authorization page used by the app pairing flow. Pricing: Free 2 bots, Monthly 299 for up to 10 bots, Yearly 2599 for up to 50 bots, 10-day trial. The site never executes tasks. Call apps/api through the OpenAPI client generated from packages/contracts; use mock responses until S2 merges. Items: W1 to W8.
```

## S2: Control-plane API
```
[Paste SHARED RULES] You are S2. You own apps/api only.
Implement the server from the OpenAPI in packages/contracts on Postgres with forward-only migrations: account, device (pair, list, revoke), entitlement, logout, billing-webhook (signature check, idempotent), downloads links. Plans: 10-day trial, Free 2 bots, Monthly 299 up to 10 bots, Yearly 2599 up to 50 bots; expiry blocks new bots and tasks but keeps history readable. Use a payment-provider adapter interface with a fake provider for tests; do not hardcode a provider. Items: A1 to A9.
```

## S3: Desktop UI
```
[Paste SHARED RULES] You are S3. You own apps/desktop renderer code (UI only; packaging belongs to S9).
Build the three-pane UI from the reference image: left bot list (avatar, last activity, time, unread dot, search, new button, plugins entry, account), center thread with attachments and composer, right panel with the bot's live view and routines (scheduled, paused). Add the Mac-style window open and close animation. Shortcuts: Ctrl+K command and search, Ctrl+N new task, Ctrl+, settings, F6 focus movement between regions, Esc dismiss. Sign-in and device authorization screens, settings (model key entry is write-only), plan, trial and expiry banners with locked states, approval prompts. Use design tokens from packages/design-tokens. Talk to the runtime only through RuntimePort and the mock until S7 merges. Items: D1 to D14, G1, G2 (UI side).
```

## S4: Durable runtime
```
[Paste SHARED RULES] You are S4. You own packages/runtime only.
Build the durable runner on local SQLite: explicit task states with legal transitions, per-step checkpoints, restart recovery, controlled retries with caps, step and task timeouts, cancellation, duplicate prevention, idempotency keys for side effects, error classification, lease ownership and stale-process recovery, migration safety (backup, forward-only, verify), multiple bots at once, long-running tasks, the todo-list driver that works a task until complete, and revert from checkpoints for workspace changes. Depend only on HarnessPort, PermissionPort and SecretsPort mocks. Include crash-injection tests that kill the process mid-step and prove resume. Items: G1 to G3, G5, G7 to G11, R1 to R10, R12 to R14.
```

## S5: Harness adapter and model
```
[Paste SHARED RULES] You are S5. You own packages/harness-adapter only.
Implement HarnessPort as a thin adapter over the vendored OpenCode core. You are the only code allowed to import vendored internals; do not rewrite or fork them beyond what S0 patched. Support one provider path first: DeepSeek V4.1 Flash through an OpenAI-compatible endpoint with the user's key from SecretsPort. Verify streaming, tool calling and reasoning settings, long tool loops, and the case where the host forces sequential tool calls. Map harness output to the event envelope. Route every tool call through PermissionPort before it runs. Keep a provider registry so more providers can be added later. Items: H1 to H6.
```

## S6: Safety, secrets and local API guard
```
[Paste SHARED RULES] You are S6. You own packages/safety only.
Build: permission levels per bot and the permission engine in front of every tool call; bounded workspace (path normalization, symlink and traversal protection); human-approval gate with always-approve flags and approval records; safe tool execution wrappers; SecretsPort backed by Windows Credential Manager and macOS Keychain with an in-memory test double; redaction so keys never reach logs, events or UI; and the local API guard middleware: per-launch token, host allow-list, origin validation, fetch-metadata checks, CSP and frame-protection headers, rejection of browser access. Include adversarial tests for each. Items: P1 to P15, R10 (workspace side).
```

## S7: Integration and observability (Wave 2)
```
[Paste SHARED RULES] You are S7. You own packages/runtime-server and may add glue in apps/desktop/src/bridge only.
Wire everything: loopback-only local server using the S6 guard, single-instance lock, lease and stale-process recovery at boot, runtime (S4), harness adapter (S5), safety (S6), and the desktop UI (S3) over HTTP and server-sent events. Entitlement checks against apps/api with a cached copy; expired plan blocks new bots and tasks and keeps history. Build progress with live todo list, event history, error display with classification, session history and resume, and the diagnostics view and export. Replace every UI mock with the real client. Items: H7, G4, G6 to G8, G11, R11 to R13, V1 to V4, A7.
```

## S8: Automation, MCP, templates, triggers (Wave 2)
```
[Paste SHARED RULES] You are S8. You own packages/automation only.
Build the paid-plan automation manager: triggers (scheduled, webhooks, events, manual), workflows (conditions, actions, branches, loops), agents (planning, reasoning, delegation, tool use), execution engine (browser, computer, APIs and MCP), all going through the durable runner, permission engine and human approval. Add MCP tool hosting, more integrations, reusable task templates, external triggers, plan gating via EntitlementPort. Then the NEXT items behind flags: memory and learned workflows, always-on scheduling, cloud VM runner through a provider interface, delegation rules and safety reviews. Items: X1 to X10, M1 to M3, P16.
```

## S9: Packaging and release (Wave 2)
```
[Paste SHARED RULES] You are S9. You own apps/desktop packaging config, installer scripts and .github release workflows.
Produce the Windows .exe and macOS .dmg installers, code-signing and notarization hooks (placeholders for secrets), the browser-to-app authorization hand-off via deep link (coordinate through contracts only), updater and version channel, release CI, and download hosting wiring for the website links. Keep version 0.0.0 until told otherwise. Items: K1 to K5, D11 (hand-off part).
```

## S10: QA and release candidate (Wave 3)
```
[Paste SHARED RULES] You are S10. You may edit tests and fix bugs across the repo, one small PR per fix, naming the owner session in each PR.
Run and automate: Q1 kill-the-app resume, Q2 approval-bypass attempts, Q3 secret-leak scan across logs, DB and events, Q4 expiry and plan limits, Q5 local API attack tests (origin, token, browser access), Q6 migration upgrade and rollback, Q7 the full journey from website to first completed task. Re-verify every checklist item is really done; unticked or failing items go back in docs/PROGRESS.md with a reproduction. Produce a release-candidate report.
```
