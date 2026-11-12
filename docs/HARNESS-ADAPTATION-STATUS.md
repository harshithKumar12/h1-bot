# Harness adaptation status: verified before building

Branch `harness-adapt` at `daf9808`, PR #26 open and unmerged (`mergedAt: null`,
base `main` at `bcf8675`). This file is the STEP 1 audit: what actually exists on the branch, which
production call site drives it, and which test drives that real path.

Status rule used here: a module with a unit test but no production call site is
**Built-but-unwired**, not Exists. "Exists" means the shipped path calls it.

## The eight items

| # | Item | Status | Production call site | Test that drives the real path |
|---|---|---|---|---|
| 1 | HX5 `DurableTriggerRouter` | **Built-but-unwired** | none. Deliveries still reach `AutomationManager.runTrigger` (`packages/automation/src/manager.ts:1007`, called from `:580`, `:613`, `:645`) via the webhook route `packages/runtime-server/src/server.ts:1227` | `packages/automation/test/durable-trigger.test.ts` is a unit test with an injected runner; no runtime task is started by it |
| 2 | HX6 `FileSandbox` | **Built-but-unwired** | only for the read-only route: `packages/runtime-server/src/bridge.ts:197` constructs it for `GET /api/harness/sandbox` (`bridge.ts:290`). Steps still run in `context.task.workspaceDir` (`packages/runtime/src/harness-step-runner.ts:20`) | `packages/sandbox/test/sandbox.test.ts` unit tests; the runtime path is never exercised |
| 3 | HX9 `ProgressLedger`, `guardCompaction` | **Built-but-unwired** | none. `ProgressLedger` is `packages/harness-adapter/src/context/progress-ledger.ts:131`, `guardCompaction` `:90`, the durable read/write store `packages/runtime/src/audit/sqlite-progress.ts:74`; no package calls any of them (grep) | `packages/harness-adapter/test/progress-ledger.test.ts` (7 pass) and `packages/runtime/test/progress.test.ts` (store only) |
| 4 | HX11 `model_call` audit rows | **Built-but-unwired** | none emit it. `redactModelExchange` is `packages/harness-adapter/src/context/model-audit.ts:67`; the audit log accepts the kind (`packages/runtime/src/audit/audit-log.ts:18`). Tool/approval/state rows *are* wired: `packages/runtime/src/runtime.ts:858` (`state_change`), `:1288` (`approval`), `:1858`/`:1873` (`tool_call`) | `packages/runtime/test/audit-log.test.ts` (4 pass) and `model-audit.test.ts` test the pieces; no test asserts a `model_call` row from a step |
| 5 | HX13 `DelegationService` | **Built-but-unwired** | none. `packages/automation/src/delegation.ts:241`; `DurableRuntime.invokeTool` (`packages/runtime/src/runtime.ts:1783`) never consults a delegation | `packages/automation/test/delegation.test.ts` (8 pass) unit only |
| 6 | HX16 credential leases | **Built-but-unwired** | none. `CredentialBroker` is `packages/sandbox/src/credential-broker.ts:110`; the runtime still reads `SecretsPort` directly (`packages/runtime/src/runtime.ts:462`-`:466`) and the adapter fetches the provider key per run through `SecretsPort` | `packages/sandbox/test/credential-broker.test.ts` (9 pass) unit only |
| 7 | Pre-flight approval bundle | **Built-but-unwired at task start** | the endpoint exists: `HarnessApprovalService.preflightBundle` (`packages/runtime-server/src/approval-service.ts:232`), route `POST /api/harness/approvals/preflight` (`server.ts:1320`), renderer screen `ApprovalBundle.tsx`. **Nothing calls it when a task starts**: `PolicyPort.dryRun` is invoked only there (`approval-service.ts:243`), and no runtime code calls `dryRun`. Bundle rows also cannot be approved: `resolve` refuses a decision without run/step scope (`packages/runtime/src/approvals/store.ts:325`-`:329`), which acceptance test 1 asserts as a known gap | `packages/runtime-server/test/harness-acceptance.test.ts:363` (test 1) drives the endpoint, not a task start |
| 8 | WP-I renderer surfaces | **Exists, untested** | all eight surfaces exist and are mounted: `packages/.../HarnessPanel.tsx:33`-`:42` defines inbox, bundle, autonomy, why, standing, notifications, budget, take-over; mounted at `apps/desktop/src/renderer/components/workspace/Workspace.tsx:873` with the live client from `apps/desktop/src/renderer/main.tsx:106`. But no component test and no screenshot exists (see below) | none. `apps/desktop/test/workspace-approval.test.tsx` covers the older inline approval, not these components. `docs/qa/screens/desktop-v2/` has 15 images, none of the harness |

### Item 8, surface by surface

| Surface | Component | Wired to live data | Test | Screenshot |
|---|---|---|---|---|
| Approval inbox | `ApprovalInbox.tsx` | yes, `client.approvals()` | no | no |
| Pre-flight bundle | `ApprovalBundle.tsx` | yes, `client.preflightBundle()` | no | no |
| Autonomy picker (4 levels) | `AutonomyPanel.tsx` | writes `PUT /api/harness/autonomy`; the runtime gate ignores it (finding F2) | no | no |
| Why auto-approved | `WhyAutoApproved.tsx` | `GET /api/harness/why`; empty under the default server (finding F1) | no | no |
| Standing approvals + audit | `StandingApprovals.tsx` | `GET/POST /api/harness/standing-approvals`; separate store from the gate (finding F3) | no | no |
| Notification settings/feed | `NotificationFeed.tsx` | `GET /api/harness/inbox`, `POST /tick` | no | no |
| Budgets | `BudgetMeter.tsx` | `GET /api/harness/budget` | no | no |
| Take-over | `TakeOverBar.tsx` | `POST /api/harness/take-over/{begin,end}` | no | no |

## The four additional checks

### HX3: is notification delivery retry-until-resolved?

**Partly.** `NotificationService.send` releases the dedupe key when every channel failed
(`packages/notifier/src/service.ts:141`-`:144`), so the next attempt is not lost, and the per-stage
claim in `packages/notifier/src/approval-notifier.ts:170` stops duplicates. What is missing is a
caller: approvals have no timer of their own. `tick()` is only reached through
`POST /api/harness/tick` (`server.ts:1339`) or the panel's check button. There is no retry/backoff
loop, so an unattended desktop with a failing channel retries only when something asks it to.

### `/api/harness/why` under the default policy

**Broken in the default path.** `why.autoApproved` reads `options.policy?.decisions()`
(`packages/runtime-server/src/bridge.ts:295`), the in-memory policy, while `startLocalServer` opens
the runtime with **no `PolicyPort` at all** (`packages/runtime-server/src/app.ts:214`-`:225`) and
`wireHarness` without `policy` (`app.ts:240`). The durable `policy_decisions` rows the runtime writes
(`runtime.ts` `recordPolicyDecision`) are never read by the route.

### PHASE 0 step 4: is the design documented?

**Yes, and it is accurate about the rule but not about one call.** `docs/DECISIONS.md:236`-`:240`
states the pause/no-live-wait rule and the single-use scoped token; `docs/VENDORING.md:310`-`:332`
records that OpenCode's interactive prompts are disabled through a permissive core ruleset and that
the `execute.before` plugin is the enforcement point, with no `packages/opencode-core` patch. The
patch list is `docs/VENDORING.md:188`-`:199` (P1-P10). Two drifts to correct:

- `docs/DECISIONS.md:243` names `packages/safety/src/policy/{tiers,risk-policy}.ts`; the files are
  `packages/safety/src/permissions/{risk-tiers,tiered-policy}.ts`.
- `DECISIONS.md:240` says the plugin routes every call "through the policy". It routes through the
  legacy `PermissionPort` (`packages/harness-adapter/src/adapter.ts:102`, `permission-gate.ts:32`),
  which knows permission levels but not risk tiers.

### Acceptance simulation coverage

`packages/runtime-server/test/harness-acceptance.test.ts`, 12 tests, all passing:

| Required assertion | Test | Verdict |
|---|---|---|
| pre-flight bundle asked once at start | `:363` | **Missing**: test 1 calls the bridge by hand; no task-start path |
| blocked step waits durably, no live promise/socket/thread | `:400` | Exists (structural: the runner returns, the row stays) |
| independent work continues through all 10 hours | `:748` | **Partial**: an independent branch completes while a dependency branch parks, but not across the 10 hourly ticks |
| notified at once, then reminded, then escalated | `:439` | Exists |
| decision at hour 8 resumes at that step with the scoped token, no double execution | `:475` | Exists |
| kill/restart mid-wait | `:521` | Exists (real close/reopen of the runtime on the same SQLite file) |
| kill/restart mid-tool | `:552` | Exists (crash thrown after the tool ran, then close/reopen) |
| expired and mismatched token rejected | `:592` | Exists |
| timeout fails closed, never auto-approves | `:631` | Exists |
| install without scripts does not ask, install script asks | `:656` | Exists |
| budget stops a runaway loop | `:694` | Exists |
| cancel is durable across restart | `:719` | Exists |

## Findings outside the eight that block the design target

- **F1: no policy in the shipped runtime.** `app.ts:214` passes no `policy` or `autonomy`, so
  `gateToolCall` falls back to the legacy permission engine (`runtime.ts:1946`) and none of the
  tiered behaviour, durable `policy_decisions`, autonomy or `why` is active in the app. Tests inject
  the policy, which hides this.
- **F2: the autonomy picker has no effect.** `bridge.ts:236`-`:246` persists the level in `settings`;
  the gate uses the constructor value fixed at `runtime.ts:421`.
- **F3: standing approvals are two different stores.** The bridge lists/revokes a `settings` JSON
  list (`bridge.ts:250`), while the gate reads and consumes the `standing_approvals` table
  (`runtime.ts:1586`, `:1605`). Nothing inserts into that table, so no standing approval can be
  granted, and revoking through the UI changes nothing the gate looks at.
- **F4: the in-core gate is not policy-aware** (see PHASE 0 step 4 above). With a model-driven step
  that tries a tier2 tool, the legacy gate can block on its own approval wait, which contradicts
  "the wait holds nothing".

## What this audit opens, and what it does not

Build (and only this):

- A1 (`packages/runtime/src`, `packages/safety/src`, `packages/harness-adapter/src`,
  `packages/automation/src`): HX5 router call site, HX9 per-turn progress read/write and compaction
  guard, HX11 `model_call` rows from a real run, HX13 delegation enforcement in `invokeTool`, HX16
  per-run credential lease in the adapter's secret resolution, plus the two production call sites
  the design needs: **pre-flight at task start** (item 7) and **policy injection** for F1/F4 (a
  `PolicyPort`-backed `PermissionPort` used by the adapter gate).
- A2 (`packages/runtime-server/src`, `packages/notifier/src`, `apps/desktop/src/bridge`):
  HX6 sandbox-owned bot workspace at startup, autonomy read per gate evaluation (F2), standing
  approvals on the durable table (F3), durable `why` (F1), notification retry loop, and the
  acceptance simulation extension for task-start pre-flight and 10-hour independent work.
- A3 (`apps/desktop/src/renderer`, `apps/desktop/test`): tests and screenshots for the eight
  surfaces, including empty and error states.

Not rebuilt: every Exists row above (channels, reminders, durable approvals, budgets, todo graph,
take-over, audit log kinds, renderer layout).

## Evidence commands used for this audit

```
git grep -n "DurableTriggerRouter|DelegationService|ProgressLedger|guardCompaction|FileSandbox|CredentialBroker|redactModelExchange" -- packages
git grep -n "model_call" -- packages apps
git grep -n "dryRun" -- packages apps
bun test packages/harness-adapter/test/progress-ledger.test.ts packages/runtime/test/audit-log.test.ts
```
