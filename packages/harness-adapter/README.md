# Harness adapter (packages/harness-adapter)

- **Owner session:** S5
- **Checklist items:** H1–H6

## Purpose
Thin HarnessPort adapter over the vendored OpenCode core (packages/opencode-core). The ONLY code that imports vendored internals. Ships no provider of its own: the runtime registers the user's OpenAI-compatible endpoint and model name, and the key comes from SecretsPort.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/harness-adapter build
bun run --filter @h1bot/harness-adapter typecheck
bun run --filter @h1bot/harness-adapter test
```
