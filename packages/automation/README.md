# Automation, MCP, templates, triggers (packages/automation)

- **Owner session:** S8
- **Checklist items:** X1–X10, M1–M3, P16

## Purpose
Paid-plan automation manager: triggers, workflows, agents, execution engine over the durable runner + permission engine + human approval. MCP tool hosting, templates, plan gating via EntitlementPort.

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run `build`, `test` and `typecheck`
against it. Implement the checklist items above; do not edit root config or
`packages/contracts` (file a request in `docs/CONTRACT-REQUESTS.md` instead).

## Commands
```bash
bun run --filter @h1bot/automation build
bun run --filter @h1bot/automation typecheck
bun run --filter @h1bot/automation test
```
