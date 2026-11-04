# Website (apps/web)

- **Owner session:** S1
- **Checklist items:** W1–W8

## Purpose
Public marketing website and auth surface: landing, features, pricing, download, docs, account, device authorization, post-download. It NEVER executes tasks.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/web build
bun run --filter @h1bot/web typecheck
bun run --filter @h1bot/web test
```
