# Ownership

One owner per directory. If you need a change outside your area, ask the owner (or
file a contract request); do not edit it yourself.

## Directories

| Path | Owner | Branch | Notes |
|---|---|---|---|
| `apps/web` | S1 | `s1-web` | Website and account UI. Never executes tasks. |
| `apps/api` | S2 | `s2-api` | Control-plane API + Postgres migrations. Implements the contract OpenAPI. |
| `apps/desktop` | S3 (UI) / S9 (packaging) | `s3-desktop-ui` / `s9-release` | Desktop shell and renderer. Framework reused from `packages/opencode-core/packages/desktop`. |
| `packages/contracts` | **S0 (frozen)** | `s0-foundation` | Read-only for everyone else. Request changes via `docs/CONTRACT-REQUESTS.md`. |
| `packages/design-tokens` | S0 | `s0-foundation` | Extracted from `docs/design.md`; consumed by S1 and S3. |
| `packages/runtime` | S4 | `s4-runtime` | Durable runner + local SQLite. |
| `packages/harness-adapter` | S5 | `s5-harness` | Only code allowed to import vendored OpenCode internals. |
| `packages/safety` | S6 | `s6-safety` | Permissions, workspace bounds, secrets, local API guard. |
| `packages/runtime-server` | S7 | `s7-integration` | Loopback HTTP/SSE server wiring. |
| `packages/automation` | S8 | `s8-automation` | Triggers, workflows, MCP, templates. |
| `packages/connectors` | FB9 | `fb9-connectors` | Connector-driven nudge loop. Read-only Gmail/Calendar over `ConnectorPort`; behind the `connectors` flag. |
| `packages/opencode-core` | **S0** (patches) / S5 (consumption) | `s0-foundation` | Vendored harness. Only S0 re-vendors or patches it; S5 reads through `HarnessPort`. |
| `assets/brand` | S0 | `s0-foundation` | Logo and wordmark. Read-only for others. |
| `docs/` | S0 (structure) / each session (own notes) | — | Each session edits only its own `PROGRESS.md` row/notes. |
| `scripts/` | S0 | `s0-foundation` | Vendoring, rename and scaffolding tooling. |
| root config (`package.json`, `tsconfig.base.json`, `.oxlintrc.json`, `.gitignore`) | S0 | `s0-foundation` | Never edit from a feature session; add dependencies in your own package. |
| `CHECKLIST.md` | everyone | — | Tick only your own item IDs. |

## Rules

1. Work in a git worktree on your own branch; never commit to `main`.
2. Edit only directories you own. `packages/contracts` is frozen.
3. Root config and lockfiles are S0-owned.
4. Add dependencies only to your own package, then run `bun install` from the repo root.
5. Never store or log model API keys; use `SecretsPort`.
6. Run `bun run check` before committing.
7. Tick your `CHECKLIST.md` items and update your `docs/PROGRESS.md` row/notes.

## Worktrees

Each session gets one worktree and one branch, so parallel sessions never share a
working directory or the root `node_modules`.

```bash
# from the main checkout (D:\h1-bot)
git worktree add ../h1bot-s1-web -b s1-web main
cd ../h1bot-s1-web
bun install
```

- Branch names are the ones in the table above (`s1-web`, `s2-api`, …) — short,
  hyphenated, no `feat/` prefix.
- Base every branch on `main` after S0 has merged.
- Each worktree installs its own `node_modules`; do not share one between worktrees.
- `packages/opencode-core/` is a nested workspace with its own lockfile: after
  changing anything under it, run `bun install` inside `packages/opencode-core`.
- Remove a finished worktree with `git worktree remove ../h1bot-s1-web` (add
  `--force` only when you are sure its uncommitted work is disposable).

