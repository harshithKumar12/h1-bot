# Local runtime server (packages/runtime-server)

- **Owner session:** S7
- **Checklist items:** H7, G4, G6–G8, G11, R11–R13, V1–V4, A7

## Purpose
Loopback-only HTTP/SSE server wiring the desktop UI to the runtime, harness adapter and safety. Single-instance lock, lease ownership, stale-process recovery, event history, diagnostics.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/runtime-server build
bun run --filter @h1bot/runtime-server typecheck
bun run --filter @h1bot/runtime-server test
```

## Long-running agent

A task may park for hours waiting on a human. The server holds **no promise,
socket or thread** for that wait: the parked state is rows in SQLite and every
transition is a normal request.

### States

Task states (`TASK_STATES`): `queued → running → waiting_approval → running →
done`, plus `paused`, `failed`, `cancelled`. `waiting_approval` is entered when
a tool call needs a human; the runtime records the paused step and returns.

Approval requests (`APPROVAL_STATUSES`): `pending`, `escalated`, `approved`,
`rejected`, `expired`. `escalated` is still **open** — it means the first human
did not answer in time, never that anything was approved. Only `approved` mints
a scoped token, and that token is bound to the task, run incarnation, step and
tool call; it is consumed exactly once and rejected if expired or mismatched.

### Who calls `tick()`

Nothing inside the server starts an approval timer. A caller drives the clock:

- `POST /api/harness/approvals/tick` (`HarnessApprovalService.tick(now)`), or
- `HarnessApprovalService.tick()` directly from an embedded scheduler.

Each tick performs, in order: notify newly opened requests, expire overdue
requests (fails the parked task closed), send a reminder (30 min), escalate
(2 h, at most twice). Ticks are idempotent and safe to call as often as you
like: notification/reminder/escalation markers are stored in `settings`, so a
restart does not resend a message, and a repeated tick at the same instant does
nothing. A tick never approves anything.

### What is durable

Everything needed to survive a process kill:

| Data | Table / store |
| --- | --- |
| Approval requests, decisions, signed-link payloads | `approval_requests`, `approval_decisions`, `approval_tokens` |
| Task/step progress and paused step | `tasks`, `steps`, `run_state` |
| Tool side-effect cache (prevents re-running a completed tool) | `settings` (`sideeffect:*`) |
| Budget usage and limits | `budget_state` |
| Settings, notification/escalation markers, signing key, take-over lease | `settings` |
| Sandbox records | `sandbox_snapshots` |

On restart the runtime recovers interrupted runs: `waiting_approval` tasks stay
parked on the same step id and can still be decided; a step that already ran
its tool returns the cached result instead of executing it again.

### HTTP surface

`/api/harness/approvals` (list, `pending`, `:id`, `:id/decide`,
`:id/decide-signed`, `preflight`, `tick`), `/inbox`, `/autonomy`,
`/standing-approvals`, `/budget`, `/take-over`, `/sandbox`, `/why`.

### Explicit non-claims

- **No phone approval.** The notifier produces signed decision URLs and a
  notification port; actually delivering a push/SMS/email and authenticating
  the human is out of scope. This package verifies the signature and expiry of
  a decision it receives.
- **No containers.** Take-over pauses and leases a task; it does not isolate or
  move the process into a container.
- **No OS-level sandbox.** The sandbox store records the policy (workspace
  roots, allowed paths) and the runtime enforces path checks in-process. There
  is no seccomp, VM, namespace or filesystem jail.
- **No enforcement of autonomy/standing approvals yet.** The bridge stores and
  reads them, but the runtime still gates on its own policy and hard-coded
  `act_within_limits`; a stored standing approval does not auto-approve.
- **Pre-flight bundles are advisory.** Rows created by `preflightBundle` have no
  run/step scope, so approving one cannot mint a token
  (`approval_scope_missing`). The runtime raises its own request when the step
  actually runs.
- **Budgets cover tool calls.** `BudgetedStepRunner` checks and consumes before
  each `callTool`; model tokens/cost and wall-clock time are not metered here.
- **Tasks run sequentially.** The runtime's todo list drops `dependsOn`, so
  independent branches are not executed in parallel; `TodoGraph` models the
  dependency, the executor does not use it yet.

