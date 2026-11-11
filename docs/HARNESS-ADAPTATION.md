# Harness adaptation (HX1–HX16)

Goal: a customer-chat automation left idle for ten hours must not lose those
hours because one step wanted approval at hour five.

- Low-risk actions never ask.
- Needed approvals are collected and asked **once, early**, as a bundle.
- A waiting step never blocks independent work.
- The human is notified at once, reminded, then escalated.
- The wait is durable and costs nothing: **no live promise, socket or thread is
  held while an approval is pending**.

This file is the audit that started the work. Every row says what already
existed before the adaptation, where it lives, and which work package owns the
gap. It is not a plan to rebuild what is already shipped.

Status values: **Exists** (works, no change needed), **Partial** (some of it
works; the gap is named), **Missing** (no implementation).

| # | Requirement | Status | What exists | Gap | Owner |
|---|---|---|---|---|---|
| 1 | `waiting_approval` is a first-class durable state; run state is versioned; resume skips finished steps | Partial | `packages/contracts/src/state/task-state.ts` has all seven states and legal transitions; `packages/runtime/src/runtime.ts` (`executeTask`, `recoverInterrupted`) reports waiting tasks; `steps` rows and todo-scoped keys survive restarts | The wait is a live `Promise` in `approvalWaiters`; there is no versioned run state; resume re-enters the model step from the top without a persisted pause reason or a consumed decision | WP-B |
| 2 | Durable approval request: run, step, tool, full args, risk summary, proposed outcome, timestamps, expiry | Partial | `packages/safety/src/permissions/approval-gate.ts` builds records with tool, redacted args, fingerprint, expiry, mandatory flag, single-use consumption; `packages/runtime` has an `approvals` table | The runtime table stores only `request_id/tool_call/reason/outcome`; gate records are in memory; no risk summary, proposed outcome, step/run ids or bundle id | WP-B |
| 3 | Notification channels behind a port: desktop toast, in-app inbox, webhook, email; authenticated decision endpoint | Missing | `packages/automation/src/registry.ts` has a workflow `Notifier` (recording only), unrelated to approvals | No `NotificationPort`, no channel adapters, no inbox queue, no decision callback endpoint | WP-C |
| 4 | Approval timeouts: reminder, escalation chain, explicit fail-closed default, never silent auto-approve | Partial | `ApprovalGate` expires a pending request after a timeout and resolves it as a rejection (`finishPending('expired','timeout')`); runtime step/task timeouts exist | No reminder, no escalation chain, no expiry column in the runtime record, no `approval.expired` event on the durable task | WP-B |
| 5 | Trigger → durable run mapping; start a new run or signal a waiting one; idempotent dedupe | Partial | `packages/automation` has triggers, `AutomationManager.runTrigger`, an in-memory `TriggerLedger`, `automation_trigger_ledger`, and persistence | Triggers call automation workflows, not the durable runner; no start-or-signal decision; dedupe is per-process unless the app wires the SQLite ledger | WP-G |
| 6 | Per-bot isolated persistent workspace with snapshot lifecycle; egress only through harness tools | Partial | `packages/safety/src/workspace/bounded-workspace.ts` (path bounding, size caps) and `packages/runtime/src/snapshot.ts` (workspace snapshots for revert); runtime takes one `workspaceDir` | No sandbox lifecycle (`create/use/snapshot/persist/destroy`), no per-bot identity, no egress policy; snapshots are for revert, not for restore-to-another-bot | WP-F |
| 7 | Scoped approval token minted on approval, verified in the execution layer; expired/mismatched rejected | Partial | `PermissionEngine.authorize` returns a single-use, TTL-bound `PermissionGrant`; `consume` refuses replay | The grant is a random UUID with no `runId/stepId/tool/argsHash/approver/signature`; nothing verifies it in the harness execution layer across a restart | WP-A |
| 8 | Dependency-aware todo branches: blocked vs free; other work continues while a step waits | Missing | Todos are a flat `TodoItem[]`; the driver picks the first pending/in-progress item (`executeTask`) | A paused/in-progress item blocks the whole task; no `dependsOn`, no blocked state, no parallel branches | WP-D |
| 9 | Compaction never drops the plan and open todos; durable progress artifact read every turn | Missing | `packages/runtime/src/snapshot.ts` and checkpoints store todo state; harness `buildRunPrompt` re-sends the goal each step | No compaction policy, no durable `ProgressArtifact`, nothing reads it at the start of a turn | WP-E |
| 10 | Policy lives outside the model and logs every decision | Partial | `packages/safety/src/permissions/policy.ts` is a stateless, model-independent policy; `PermissionEngine` evaluates before execution | Decisions are not persisted or emitted as events; no `policy.decision` audit trail with args hash and reason | WP-A |
| 11 | Structured events: model calls (redacted prompt/response/tokens), tool calls, approvals, state changes; reconstruct a run | Partial | `packages/contracts/src/events/envelope.ts`; `packages/runtime` `events` table with seq; adapter maps vendor events (`event-mapper.ts`) | No model-call audit record (tokens, redacted prompt/response), no tool/approval/state audit query, no trajectory builder | WP-E |
| 12 | Token, cost, wall-clock and tool-call budgets checked before each step; durable cancel; take-over hands the workspace to a human | Missing | Step/task timeouts and durable cancellation exist in `runtime.ts` | No budget ledger or pre-step check; no take-over lease that hands the same workspace to a human | WP-D |
| 13 | Child agents with narrowed tools/policy; parent waits or continues; child approvals surface to the right human | Partial | `Task.parentId`; `packages/automation/src/agents.ts` has plans, delegation review and a counter | No delegation port, no narrowed policy enforcement on the child, no approval routing to the parent's human | WP-G |
| 14 | Idempotency keys stored per step and reused on resume | Partial | `steps.idempotency_key`; `settings` side-effect ledger keyed by task/todo/tool/args; `invokeTool` returns cached results | The approval pause path is not keyed through steps; a crash between approval and tool execution can re-ask or re-run | WP-B |
| 15 | Five risk tiers, per-bot autonomy ladder, standing approvals with an audit log | Partial | Three permission levels (`levels.ts`), tool categories and a mandatory-approval flag; `AlwaysApproveFlag` with TTL, use cap and scope | No tier 0–4 model, no `suggest/draft/act/report` ladder, no promotion from repeated decisions, flags are in memory and not audited | WP-A |
| 16 | Credential broker with short-lived scoped leases; secrets injected by the harness and scrubbed from context/logs/output | Partial | `SecretsPort`, OS credential store, `Redactor`, `RedactingSecrets`; adapter resolves the model key per run | No lease/expiry/scope, no broker, no scrub of tool output or model context | WP-F |

## Design rule chosen (why the wait holds nothing)

`docs/DECISIONS.md` records the rule and its consequences. In one sentence:
when policy returns **Ask**, the harness step ends with a *paused* outcome; the
runner persists the wait and returns; on a decision a **fresh** harness step
re-executes the approved call with a scoped, single-use token. No promise,
socket or thread outlives the step.

OpenCode's own interactive permission prompts are disabled; every tool call
goes through H1bot's policy gate using the vendored plugin `execute.before`
hook (`packages/harness-adapter/src/permission-plugin.ts`). No patch to
`packages/opencode-core` is required, so `docs/VENDORING.md` only gains a note.

## Work packages

| WP | Paths | Items |
|---|---|---|
| WP-A | `packages/safety` | 2 (policy), 7 (tokens), 10 (audit), 15 (tiers/ladder) |
| WP-B | `packages/runtime/src/approvals`, migration `0005` | 1, 2, 4, 14 |
| WP-C | `packages/notifier`, migration `0009` | 3 |
| WP-D | `packages/runtime/src/scheduler`, `src/budgets`, migration `0006` | 8, 12 |
| WP-E | `packages/harness-adapter/src/context`, `packages/runtime/src/audit`, migration `0007` | 9, 11 |
| WP-F | `packages/sandbox` | 6, 16 |
| WP-G | `packages/automation`, migration `0008` | 5, 13 |
| WP-H | `packages/runtime-server`, `apps/desktop/src/bridge` | integration + acceptance simulation |
| WP-I | `apps/desktop/src/renderer` | approval inbox, bundle, autonomy, why-auto-approved, standing approvals, notifications, budgets, take-over |
