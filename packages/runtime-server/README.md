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
