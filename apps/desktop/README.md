# Desktop app (apps/desktop)

- **Owner session:** S3 (shell by S9)
- **Checklist items:** D1–D14, G1, G2 (UI side)

## Purpose
Desktop application. Reuses the vendored Electron desktop from packages/opencode-core (framework preserved); S3 owns renderer UI, S9 owns packaging. UI talks to the runtime only through RuntimePort.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/desktop-app build
bun run --filter @h1bot/desktop-app typecheck
bun run --filter @h1bot/desktop-app test
```
