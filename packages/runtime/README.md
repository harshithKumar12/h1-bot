# Durable runtime (packages/runtime)

- **Owner session:** S4
- **Checklist items:** G1–G3, G5, G7–G11, R1–R10, R12–R14

## Purpose
Durable runner on local SQLite: task state machine, per-step checkpoints, restart
recovery, retries with caps, timeouts, cancellation, idempotency, error
classification, lease ownership, todo-list driver, revert from checkpoints.

Implementations receive only the frozen contract ports (`HarnessPort`,
`PermissionPort`, `SecretsPort`). The runtime never reads an API key directly and
never writes one to SQLite.

## Status
Implemented and covered by 50 Bun tests across 10 files, including a real
crash-injection test that kills a child process mid-step and proves the parent
resumes without repeating finished work or replaying a committed side effect.

## Commands
```bash
bun run --filter @h1bot/runtime typecheck
bun run --filter @h1bot/runtime test
bun run --filter @h1bot/runtime lint
```

## Quick start
```ts
import { DurableRuntime } from '@h1bot/runtime'

const runtime = await DurableRuntime.open({
  dbPath: '/path/to/runtime.db',
  harness,        // HarnessPort
  permission,     // PermissionPort — gates every tool call
  secrets,        // SecretsPort — used only for redaction
})

const bot = await runtime.createBot({
  name: 'Researcher',
  model: { provider: 'deepseek', model: 'deepseek-chat' },
  instructions: 'Standing instructions for every task.',
})

const task = await runtime.createTask(
  {
    botId: bot.id,
    goal: 'Research and write a report',
    workspaceDir: '/path/to/workspace',
    permissionLevel: 'workspace_write',
    model: { provider: 'deepseek', model: 'deepseek-chat' },
  },
  { todos: [{ id: 't1', title: 'Collect sources' }, { id: 't2', title: 'Write draft' }] },
)

await runtime.runTask(task.id)
```

Without a `stepRunner`, the runtime uses `HarnessStepRunner`: one harness run per
todo item, harness events forwarded into the durable event log. Pass a custom
`stepRunner` for tests or specialised work.

## What the runtime guarantees

| Area | Behaviour |
|---|---|
| States (R1) | `queued → running → waiting_approval → paused → failed / cancelled / done`; illegal transitions throw `invalid_transition`. |
| Checkpoints (R2) | A `before`/`after` checkpoint per step, with a workspace snapshot; checkpoints are append-only. |
| Recovery (R3) | `recoverInterrupted()` reclaims dead owners, reports resumable tasks, and `runTask` continues from the last completed todo. |
| Retries (R4) | Retryable errors up to `maxStepAttempts` / `maxAttempts` with exponential backoff; caps are enforced, not advisory. |
| Timeouts (R5) | Per-step and per-task deadlines abort the attempt and fail with `step_timeout` / `task_timeout`. |
| Cancellation (R6) | `cancel()` aborts the active run; the step and task settle as `cancelled` and stay readable. |
| Duplicate prevention (R7) | An in-process `runTask` is deduplicated; step rows are unique per `(task, seq)`; a running todo resumes its step instead of creating a second one. |
| Idempotency (R8) | `StepContext.callTool` and `runSideEffect` key side effects per todo (`taskId:todoId`), so a crash-and-restart cannot repeat a committed effect. |
| Error classification (R9) | `retryable`, `needs_approval`, `fatal` from `@h1bot/contracts`; approval waits are durable across restart. |
| Revert (R10) | `revert(taskId, checkpointId)` restores the checkpointed workspace and refuses while a run is active. |
| Leases (R12) | Owner ids are `host:pid:random`; heartbeats renew the lease and a lost lease aborts the run. |
| Stale recovery (R13) | Expired leases, or leases owned by a dead local PID, are reclaimed before resumption. |
| Migrations (R14) | Forward-only, checksummed migrations; a pre-migration `VACUUM INTO` backup is verified before any DDL; `verify()` checks integrity, tables, `user_version` and the migration prefix. |
| Bots/tasks (G1, G2, G5) | Bot CRUD (soft delete keeps history), tasks and todos persisted in SQLite. |
| Concurrency (G3) | `runAll()` runs independent tasks side by side up to `maxConcurrency`. |
| Long tasks (G9/G10) | The todo driver keeps taking the next pending item and accepts `addTodo` at runtime, until the list is complete. |
| Progress (G8) | `getProgress()` reports totals, current todo, step count and attempts; events are streamed through `subscribe`/`history`. |
| Component events | `appendEvent()` lets another component (automation, S8) append a domain event; the runtime owns `id`, `seq` and `ts`, redacts known secrets, persists the row and then notifies subscribers. Unknown tasks, empty types and non-JSON payloads are rejected before anything is written. |
| Bot limit (G11) | `createBot(input, { maxBots })` enforces the entitlement the server passes in; soft-deleted bots do not count. |

## Storage
The database uses only the canonical contract tables: `bots`, `tasks`, `steps`,
`checkpoints`, `events`, `approvals`, `settings`, `migrations`. The side-effect
ledger and leases use `settings` and task columns rather than new tables.

Migrations live in `src/migrations.ts`. Append a new one; never edit a shipped
migration (the checksum check will refuse to open the database).

## Secret hygiene
`SecretRedactor` pulls values from `SecretsPort`, keeps them in memory, and
redacts event payloads, task `lastError` and step errors before they are
persisted or emitted. Values shorter than 8 characters are not indexed because
they would over-redact normal text.

## Layout
```
src/runtime.ts              DurableRuntime (state machine, driver, tools, leases)
src/harness-step-runner.ts  default one-run-per-todo runner
src/sqlite/database.ts      migrations, pre-migration backup, verify
src/migrations.ts           forward-only migration list
src/snapshot.ts             bounded workspace capture/restore
src/redactor.ts             SecretPort-backed redaction
src/types.ts                public runtime types (extends the frozen contracts)
src/util.ts                 ids, stable hashing, sleep
test/                       state, bots, events, runner, lease, revert, migrations, tool, crash, smoke
```

## Out of scope for S4
Rendering progress in the desktop UI (S3), computing entitlement/plan limits
(S2/S7), the loopback local API and single-instance lock (S7), and the workspace
sandbox/permission policy itself (S6). The runtime provides the durable
primitives and the enforcement hooks those sessions call.
