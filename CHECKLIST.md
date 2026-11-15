# H1BOT Implementation Checklist

Tick an item only when it works end to end and its owner session has noted it in `docs/PROGRESS.md`. Owner session in brackets. [PAID] means plan-gated, [NEXT] means after the MVP.

## Foundation
- [x] F1 Vendor OpenCode (MIT) from anomalyco/opencode, keep LICENSE and upstream SHA note [S0]
- [x] F2 Rename to h1bot, every package version 0.0.0, lockfiles regenerated, build passes [S0]
- [x] F3 Remove unneeded upstream pieces, list patches in docs/VENDORING.md [S0]
- [x] F4 Disable upstream phone-home, telemetry, share and update checks [S0]
- [x] F5 ARCHITECTURE.md, PRD.md, PROGRESS.md in docs [S0]
- [x] F6 Logo and wordmark placed in assets/brand [S0]
- [x] F7 packages/contracts with ports, event schema, error classes, OpenAPI [S0]
- [x] F8 Monorepo scripts, ownership map, per-session branches and worktrees [S0]
- [x] F9 design.md placed at docs/design.md and design tokens extracted [S0]

## Website
- [x] W1 Main landing page in the design.md theme [S1]
- [x] W2 Sub pages: features, pricing, download, docs, account [S1]
- [x] W3 .dmg and .exe download buttons with OS detection [S1]
- [x] W4 Post-download landing page in the same theme [S1]
- [x] W5 Sign-up, login, trial start, plan and billing pages [S1]
- [x] W6 Pricing page: Free 2 bots, Monthly 299 for 10, Yearly 2599 for 50 [S1]
- [x] W7 Device authorization page for the app pairing flow [S1]
- [x] W8 No task execution anywhere on the public site [S1]

## Account, licensing, billing (server)
- [x] A1 Account endpoints (sign-up, login) [S2]
- [x] A2 Device endpoint: pair, list, revoke [S2]
- [x] A3 Entitlement endpoint: plan, bot limit, trial end, expiry state [S2]
- [x] A4 Logout endpoint [S2]
- [x] A5 Billing-webhook endpoint with signature check and idempotency [S2]
- [x] A6 10-day trial, Free 2 bots, Monthly 299 / 10 bots, Yearly 2599 / 50 bots [S2]
- [x] A7 Expiry rule: block new bots and tasks, keep history [S2, S7]
- [x] A8 Postgres schema and forward-only migrations [S2]
- [x] A9 Download links endpoint for .dmg and .exe [S2]

## Desktop app UI
- [x] D1 Three-pane layout from the reference: bot list, thread, side panel [S3]
- [x] D2 Bot list with avatar, last activity, time, unread dot, search, new button [S3]
- [x] D3 Thread view with attachments and composer [S3]
- [x] D4 Side panel: live view of the bot's work and routines (scheduled, paused) [S3]
- [x] D5 Mac-style window open and close animation [S3]
- [x] D6 Ctrl+K command and search [S3]
- [x] D7 Ctrl+N new task [S3]
- [x] D8 Ctrl+, settings [S3]
- [x] D9 F6 focus movement between regions [S3]
- [x] D10 Esc closes or dismisses the current interaction [S3]
- [x] D11 Sign-in and device authorization screens [S3, S9] (L7: app-side done; L9: the "Enter a code" screen redeems the typed code, a valid credential opens the workspace on relaunch, and wrong/used/expired codes each show a clear message - proven on the installed build in `docs/release/ACCEPTANCE.md` run 3)
- [x] D12 Settings: model key entry (write-only), permissions, account [S3]
- [x] D13 Plans, trial and expiry banners; locked states for new bots and tasks [S3]
- [x] D14 Approval prompts UI [S3]
- [ ] D15 Voice input in composer [NEXT] [S3]

## Agent and task management
- [x] G1 Create, edit, delete bots [S3, S4]
- [x] G2 Give bots tasks and standing instructions [S3, S4]
- [x] G3 Run multiple bots at once [S4]
- [x] G4 Central workspace for all active tasks [S3, S7]
- [x] G5 Persistent bot and task data in SQLite [S4]
- [x] G6 View current and past sessions [S3, S7]
- [x] G7 Resume interrupted work [S4, S7]
- [x] G8 Track execution and progress [S4, S7]
- [x] G9 Long-running task support [S4]
- [x] G10 Todo-list driven work until the task is complete [S4]
- [x] G11 Bot limit enforced by entitlement [S4, S7]

## Durable execution
- [x] R1 Explicit task states and legal transitions [S4]
- [x] R2 Checkpoints per step [S4]
- [x] R3 Restart recovery from last checkpoint [S4]
- [x] R4 Controlled retries with caps [S4]
- [x] R5 Step and task timeouts [S4]
- [x] R6 Cancellation [S4]
- [x] R7 Duplicate prevention [S4]
- [x] R8 Idempotency keys for side effects [S4]
- [x] R9 Error classification (retryable, needs approval, fatal) [S4]
- [x] R10 Revert after a mistake from a checkpoint (workspace changes) [S4, S6]
- [x] R11 Single-instance control [S7]
- [x] R12 Lease ownership [S4, S7]
- [x] R13 Stale-process recovery [S4, S7]
- [x] R14 Database migration safety (backup, forward-only, verify) [S4]

## Harness and model
- [x] H1 Thin adapter over vendored OpenCode, no rewrite [S5]
- [x] H2 Bring-your-own key, one provider path first [S5]
- [x] H3 DeepSeek V4.1 Flash via OpenAI-compatible endpoint, tool calling verified [S5]
- [x] H4 Streaming events from harness into the event envelope [S5]
- [x] H5 Tool execution routed through the permission engine [S5, S6]
- [x] H6 Provider switch point kept open for more providers [S5]
- [x] H7 UI, backend and harness connected end to end [S7, S7b]

## Safety and security
- [x] P1 Agent asks before consequential actions [S6]
- [x] P2 Permission levels per bot [S6]
- [x] P3 Bounded workspace [S6]
- [x] P4 Explicit human approval for uncertain steps and for actions flagged as always-approve [S6]
- [x] P5 Safe tool execution [S6]
- [x] P6 Permission engine in front of every tool call [S6]
- [x] P7 Local API authentication with per-launch token [S6]
- [x] P8 Host allow-list [S6]
- [x] P9 Origin validation [S6]
- [x] P10 Fetch metadata checks [S6]
- [x] P11 Protection against unauthorized browser access [S6]
- [x] P12 Content Security Policy [S6]
- [x] P13 Frame protection [S6]
- [x] P14 Secret management in OS credential store (Windows Credential Manager; macOS Keychain) [S6] (L11: the approval signing key moved off disk into the store, `approval.signingKey`; see `docs/PROGRESS.md` L11)
- [x] P15 No accidental API-key exposure in logs, events, UI, crash reports [S6]
- [ ] P16 Delegation rules and safety reviews between bots [NEXT] [S8]

## Visibility
- [x] V1 Visible progress with live todo list [S7]
- [x] V2 Event history per task [S7]
- [x] V3 Errors shown with classification [S7]
- [x] V4 Diagnostics view and export [S7]

## Automation and integrations [PAID]
- [x] X1 Triggers: scheduled, webhooks, events, manual [S8]
- [x] X2 Workflows: conditions, actions, branches, loops [S8]
- [x] X3 Agents: planning, reasoning, delegation, tool use [S8]
- [ ] X4 Execution engine: browser, computer, APIs/MCP [S8]
- [x] X5 Goes through durable runner, permission engine and human approval [S8]
- [x] X6 Integrations and automation gated by plan [S8]
- [x] X7 More MCP tools and integrations [S8]
- [x] X8 Reusable task templates [S8]
- [x] X9 External triggers [S8]
- [x] X10 Automation manager for enterprise use [S8]

## Persistent intelligence and execution [NEXT]
- [ ] M1 Memory, context, learned workflows [S8]
- [ ] M2 Always-on agents, scheduling, computer environments, proactive work [S8]
- [ ] M3 Run bots online through affiliated VM providers [S8]

## Packaging and release
- [x] K1 Windows .exe installer [S9]
- [x] K2 macOS .dmg installer [S9]
- [x] K3 Browser-to-app authorization hand-off (deep link) [S9]
- [x] K4 Updater and version channel [S9]
- [x] K5 Release CI and download hosting [S9]
- [x] K6 Packaged installer boots the real local runtime, never mock data [L4]

## QA
- [x] Q1 Kill-the-app test: task resumes after crash [S10]
- [x] Q2 Approval bypass attempts fail [S10]
- [x] Q3 Secret leak scan across logs, DB, events [S10]
- [x] Q4 Expiry and plan-limit paths [S10]
- [x] Q5 Origin, token and browser-access attack tests against local API [S10]
- [x] Q6 Migration upgrade and rollback test [S10]
- [x] Q7 Full user journey from website to first completed task [S10]
- [x] Q8 Packaged six-step journey against a live control plane [L4] (L12: the installed build walks website sign-up → pairing code → deep-link pairing → bot → model settings → task approval → kill the runtime mid-task → relaunch → approve → done; run 5 re-ran the journey on the D1/D2 fix build and closed both defects with every row passing — `docs/release/ACCEPTANCE.md` run 5)

## Harness adaptation (HX1 to HX16)
Audit and design rule: `docs/HARNESS-ADAPTATION.md`, `docs/DECISIONS.md`. Ticked rows work end to end
on the path named; unticked rows are built as a library/API but **not wired into a production path**,
and the row text says exactly what is missing.

- [x] HX1 `waiting_approval` is a durable state; the pause is a row, not a promise; resume skips finished steps. `packages/runtime/src/approvals/{store,service}.ts`, runtime `executeTask`/`recoverInterrupted`. `bun test packages/runtime/test/approval-durable.test.ts`
- [x] HX2 Durable approval request with run, step, todo, tool, redacted args, risk summary, expiry. Migration `0005` table `approval_requests`; a task-start dry run stores the whole plan as one bundle (`preflightPlan` → `requestBundle`) and a step adopts its own row (`DurableApprovalStore.adopt`) instead of asking twice. `bun test packages/runtime/test/approval-durable.test.ts`, `bun test packages/runtime/test/preflight.test.ts` (3 pass)
- [x] HX3 Notification channels behind `NotificationPort` (desktop toast, in-app inbox, webhook, email) and a signed decision endpoint. `packages/notifier/src/*`, `POST /api/harness/approvals/:id/decide-signed`, `GET /api/harness/inbox`. `bun test packages/notifier` (44 pass)
- [x] HX4 Reminder, escalation chain and fail-closed expiry; never a silent auto-approve. `packages/notifier/src/reminders.ts`, `POST /api/harness/tick`, and `startLocalServer` sweeps open asks on `H1BOT_APPROVAL_TICK_MS` (default 30 s) so notify → remind → escalate needs no manual tick. Acceptance scenarios 3 and 8
- [x] HX5 Trigger to durable run mapping with start-or-signal and idempotent dedupe. `AutomationManager` takes `dedupeStore`; `DurableTriggerRouter` claims `trigger_dedupe` before a workflow starts and appends `trigger.signal` to task history, and `startLocalServer` passes `SqliteTriggerDedupeStore(runtime.database.raw)` so a replayed webhook/schedule, including after a restart, is a duplicate. `bun test packages/automation/test/webhook-durable.test.ts` (4 pass)
- [x] HX6 Per-bot sandbox lifecycle (`create/use/snapshot/persist/destroy`) with egress only through tools. `executeTask` resolves the bot's sandbox once (list non-destroyed → `use`, else `create` under `sandboxRoot`), publishes `sandbox.ready` and hands `StepContext.workspaceDir` to the step; `startLocalServer` attaches `FileSandbox` over the runtime database with the workspace root. `bun test packages/runtime/test/sandbox-workspace.test.ts` (4 pass). No containers or VMs. L10: the root is created at boot (owner-only, clear error if impossible) and a bot with a configured folder runs there instead, with no sandbox created; the tree route refuses `../` with `workspace_escape`. `bun test test/app.test.ts`, `bun test test/sandbox-workspace.test.ts`, `bun test test/routes.test.ts`, and `bun run smoke:real` (15/15 PASS)
- [x] HX7 Scoped approval token (run, step, tool, args hash, approver, HMAC, expiry) minted on approval and verified in the execution layer. `packages/contracts/src/approvals/scoped-token.ts`; expired/mismatched rejected (acceptance scenario 7). `bun test packages/contracts/test/scoped-token.test.ts`
- [x] HX8 Dependency-aware todos: `dependsOn`, `blocked` vs `ready`, an approval parks only its own branch. `packages/runtime/src/scheduler/todo-graph.ts`, runtime `todoGraphFor`. `bun test packages/runtime/test/todo-graph.test.ts` (acceptance scenario 12)
- [x] HX9 Compaction never drops the plan or open todos; a durable progress artifact is read every turn. `packages/runtime/src/progress.ts` reads and writes the durable artifact every turn in `buildStepContext`, folds the todo list in and prepends the digest to the instructions; parity-tested against the adapter ledger. `bun test packages/runtime/test/progress-turn.test.ts` (3 pass)
- [x] HX10 Policy lives outside the model and every decision is persisted. `packages/safety/src/permissions/tiered-policy.ts`, `policy_decisions` rows written by runtime, `GET /api/harness/why` reads those rows. `bun test packages/safety` (330 pass)
- [x] HX11 Structured audit for tool calls, approvals and state changes plus a trajectory rebuild. `SqliteAuditLog` and `buildTrajectory` are written by runtime for `state_change`/`tool_call`/`approval`; the adapter accumulates each run's exchange and emits one redacted `model_call` at finish, which `runtime.recordForwardedAudit` appends as a durable row (a malformed payload is a diagnostic, never a broken step). `bun test packages/harness-adapter/test/model-call.test.ts` (2 pass), `bun test packages/runtime/test/model-call-audit.test.ts` (2 pass)
- [x] HX12 Token, cost, wall-clock and tool-call budgets checked before every step, ledger survives restart, durable cancel, human take-over aborts the run. `packages/runtime/src/budgets/durable-budget.ts`, `beginTakeOver`/`endTakeOver`, `POST /api/harness/take-over/begin`, `GET /api/harness/budget`. Acceptance scenarios 10 and 11
- [x] HX13 Child agents with narrowed tools and policy, with approvals routed to the parent's human. `options.delegation` (`DelegationPolicySource`, satisfied by `DelegationService`) is read by `gateToolCall`: a tool outside the child's allow-list is refused (`delegation_tool_denied`) and a verdict above `maxRiskTier` is refused (`delegation_tier_denied`) instead of asking, with `approvalOwner` carried on the request. `bun test packages/runtime/test/delegation-policy.test.ts` (3 pass)
- [x] HX14 Idempotency keys per step, reused across resume and across an approval pause. `settings` side-effect ledger keyed by task/todo/tool/args; acceptance scenario 6 proves a mid-tool kill neither re-runs nor re-asks
- [x] HX15 Risk tiers 0-4, per-bot autonomy ladder, durable standing approvals with use caps and an audit trail. `packages/safety/src/permissions/risk-tiers.ts`, `runtime.getAutonomy`/`setAutonomy` over `settings` (read on every gate evaluation and dry run), `standing_approvals` table read by the gate and the bridge, `GET|PUT /api/harness/autonomy`, `GET /api/harness/standing-approvals`, `POST /api/harness/standing-approvals/revoke`. `bun test packages/safety/test/tiered-policy.test.ts`, `bun test packages/runtime/test/autonomy-gate.test.ts` (2 pass)
- [x] HX16 Credential broker with short-lived scoped leases, secrets injected by the harness. `createHarnessAdapter` receives a `CredentialBroker`; the adapter leases the provider key for the life of one run scoped to bot/task/`purpose: 'model_call'` with the provider host, revokes it on finish, failure and stop, and falls back to `SecretsPort` with a `credential.lease_failed` diagnostic. `bun test packages/harness-adapter/test/credential-lease.test.ts` (3 pass)

Acceptance, all on a fake clock in `packages/runtime-server/test/harness-acceptance.test.ts` (`bun test test/harness-acceptance.test.ts`, 14 pass): the plan is dry-run once at task start and bundled without parking, a durable wait holds no promise/socket/thread, ten hours of independent work while parked, notify → remind → escalate, a decision at hour 8 resumes that step with a scoped token and no double execution, kill and restart mid-wait and mid-tool, expired and mismatched tokens rejected, timeout fails closed, install with and without scripts, a budget stops a runaway loop, and durable cancel.

Verification run on `harness-adapt` at `035a4fe` (Windows, Node-free bun 1.4.4, no live control plane):
- `bun run lint` exit 0
- `bun run typecheck` exit 0 (12 packages)
- `bun run test` exit 0, 1461 tests pass, 0 fail (design-tokens 4, contracts 58, notifier 44, harness-adapter 76, automation 287, safety 328, web 97, sandbox 27, api 121, runtime 104, runtime-server 111, desktop 204)
- `bun run build` exit 0
- `bun test test/harness-acceptance.test.ts` in `packages/runtime-server` exit 0, 12 pass / 0 fail / 210 expect() calls, 9.56 s — the full fake-clock scenario list: pre-flight bundle, durable 10 h wait holding nothing, notify/remind/escalate, hour-8 signed decision resumes, kill and restart mid-wait, kill and restart mid-tool, expired and mismatched tokens rejected, timeout fails closed, tier0 vs tier2 install, budget stops a 100-iteration loop, durable cancel, independent branch completes
- Not done, and not claimed: the six rows that were unticked at that time (HX5, HX6, HX9, HX11, HX13, HX16), notification delivery is at-most-once with no retry/backoff beyond `tick`, and phone approval is design-only (`apps/api/docs/APPROVAL-RELAY.md`)

Verification run on `harness-adapt` after the HX wiring (code at `2b09105`, the A3 merge; docs commit on top):
- `bun run lint` exit 0
- `bun run typecheck` exit 0 (12 packages)
- `bun run test` exit 0, 1535 tests pass, 0 fail (design-tokens 4, contracts 58, notifier 44, harness-adapter 81, automation 291, safety 330, web 97, sandbox 27, api 121, runtime 121, runtime-server 113, desktop 248)
- `bun run build` exit 0
- `bun test test/harness-acceptance.test.ts` in `packages/runtime-server` exit 0, 14 pass / 0 fail / 260 expect() calls, 9.98 s — the 12 scenarios above plus task-start pre-flight (one bundle, the task keeps running, no re-dry-run after restart) and ten hours of independent work while an ask stays open
- Still not done, and not claimed: notification delivery is at-most-once with no retry/backoff beyond `tick`; phone approval is design-only (`apps/api/docs/APPROVAL-RELAY.md`); HX6 has no containers or VMs

## Skills catalog and runbooks (S11)
Owner: S11. Package `packages/skills-agency` (`@h1bot/skills-agency`), runbook service and routes in
`packages/runtime-server`. Behind `H1BOT_RUNBOOKS` (default off): with it unset, no catalog route exists
and no runbook service is constructed, so an existing install behaves exactly as before.

- [x] S11-1 Vendored snapshot pinned and checked. `packages/skills-agency/vendor/agency-agents/` is `msitarzewski/agency-agents@8ae6164602c95ca78828b148b9052460ee426885`, MIT, upstream `LICENSE` kept verbatim, 71 markdown files (66 engineering roles, 5 examples) copied byte for byte with a per-file SHA-256 and byte count in `MANIFEST.json`; `examples/nexus-spatial-discovery.md` is excluded and recorded as the only exclusion. Root `NOTICE` has the "Open source licenses" entry. `bun test packages/skills-agency` (21 pass) re-hashes every file, walks the tree to prove no nexus item exists, and asserts the source never reads the filesystem or network at run time
- [x] S11-2 Typed catalog generated from the markdown, not hand-written. `scripts/build-catalog.ts` parses every engineering file into `AGENCY_CATALOG.roles` (id, name, description, full embedded prompt, H2 skills, front matter) and infers `toolNeeds` deterministically from prompt text with the evidence line per need; `src/generated/catalog.ts` is committed and `bun run --filter @h1bot/skills-agency build` fails when it is stale (`catalog is current: 66 roles, 5 examples`)
- [x] S11-3 Four runbooks, each phase delegated to a role sub-agent. Startup MVP Build, Enterprise Feature Build, Multi-Channel Marketing Campaign, Incident Response: a goal question, then steps that name a catalog role and an executable tool need, in 4+ phases that each end at a checkpoint. `validateRunbooks` runs at service construction, so an unknown role, a tool the role never declared, or a step that dropped `{{goal}}` fails at boot (`bun test packages/skills-agency/test/runbooks.test.ts`)
- [x] S11-4 Delegation is the narrowing, not the prompt. Each step becomes a real child task through `DelegationService` with the plan's `allowedTools` and risk cap; `DurableRuntime.gateToolCall` refuses a call outside that allow-list (`delegation_tool_denied`) before policy runs, so a role prompt cannot widen its own grant. Read-only steps keep the read family and are capped at `tier1` because the frozen `DelegationSpec` has no `tier0`
- [x] S11-5 Routes behind the flag. `GET /api/skills/catalog`, `GET /api/runbooks`, `GET /api/runbooks/:id`, `POST /api/runbooks/:id/start`, `GET /api/runbooks/runs`, `GET /api/runbooks/runs/:runId`, `POST .../checkpoints/:phaseId/approve|reject`, `POST .../resume`, `POST .../cancel`; each checkpoint needs an explicit human approval, and a child's tool approval surfaces as the run's `waiting_approval` plus `resume`. `bun test packages/runtime-server/test/runbooks.test.ts` (5 pass) also asserts both routes 404 with the flag off
- [x] S11-6 Fake-model Startup MVP run end to end. Nine delegated child tasks, four human-approved checkpoints, every child `done`, parent `done` with nine done todos; a second run has the read-only `scope` child attempt `shell`, and the run fails with the gate's refusal while every later step stays `pending`; a third cancels at the first open checkpoint and the run stays `cancelled` with no later phase started. `bun test test/runbooks.test.ts` in `packages/runtime-server` (5 pass / 120 expect() calls)
- Not done, and not claimed: the run registry (`GET /api/runbooks/runs`) is in memory, so a restart loses the run's own bookkeeping and any open checkpoint (the child tasks, approvals and run rows stay durable); no renderer screen uses these routes yet; the four runbooks are validated as data, so their quality as prompts is unmeasured; a checkpoint rejected by the human cancels the parent rather than offering a re-plan
