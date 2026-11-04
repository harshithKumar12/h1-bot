# Durable runtime (packages/runtime)

- **Owner session:** S4
- **Checklist items:** G1–G3, G5, G7–G11, R1–R10, R12–R14

## Purpose
Durable runner on local SQLite: task state machine, per-step checkpoints, restart recovery, retries with caps, timeouts, cancellation, idempotency, error classification, lease ownership, todo-list driver, revert from checkpoints.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/runtime build
bun run --filter @h1bot/runtime typecheck
bun run --filter @h1bot/runtime test
```
