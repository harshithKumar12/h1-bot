# Safety, secrets, local API guard (packages/safety)

- **Owner session:** S6
- **Checklist items:** P1–P15, R10 (workspace side)

## Purpose
Permission engine in front of every tool call, bounded workspace, human-approval gate, OS-backed SecretsPort (Windows Credential Manager / macOS Keychain), redaction, and the local API guard (per-launch token, host allow-list, origin + fetch-metadata checks, CSP, frame protection).

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/safety build
bun run --filter @h1bot/safety typecheck
bun run --filter @h1bot/safety test
```
