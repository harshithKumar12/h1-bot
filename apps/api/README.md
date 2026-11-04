# Control-plane API (apps/api)

- **Owner session:** S2
- **Checklist items:** A1–A9

## Purpose
Accounts, device pairing, entitlement, logout, billing webhook and download links on Postgres with forward-only migrations. Implements the OpenAPI in @h1bot/contracts.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/api build
bun run --filter @h1bot/api typecheck
bun run --filter @h1bot/api test
```
