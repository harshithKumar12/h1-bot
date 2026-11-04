# H1BOT

Bring-your-own-key desktop app for long-running AI agents. **Based on OpenCode (MIT).**

H1BOT wraps a vendored, renamed OpenCode harness in its own durable runtime, safety
layer, local server and desktop UI. You bring a model API key (first path: DeepSeek
V4.1 Flash); H1BOT never runs a model for you and never phones home.

> **Status:** Wave 0. This repository is the base monorepo (vendoring, contracts,
> scaffolds). Features are built by sessions S1–S10 against `CHECKLIST.md`; nothing
> here is a finished product yet.

## Repository layout

| Path | Owner | What it is |
|---|---|---|
| `apps/web` | S1 | Marketing website, account UI, downloads. Never executes tasks. |
| `apps/api` | S2 | Control-plane API (accounts, devices, entitlement, billing webhook, downloads). |
| `apps/desktop` | S3 / S9 | Desktop shell and UI (reuses the vendored Electron desktop). |
| `packages/contracts` | S0 (frozen) | Ports, event envelope, task state, errors, entitlement, OpenAPI, table names, mocks. |
| `packages/design-tokens` | S0 | Machine-readable copy of `docs/design.md` (colors, type, spacing, glass). |
| `packages/runtime` | S4 | Durable runner: task state machine, checkpoints, retries, recovery. |
| `packages/harness-adapter` | S5 | The only code that imports vendored OpenCode internals. |
| `packages/safety` | S6 | Permission engine, bounded workspace, secrets, local API guard. |
| `packages/runtime-server` | S7 | Loopback-only HTTP/SSE server wiring UI ↔ runtime ↔ harness. |
| `packages/automation` | S8 | Triggers, workflows, MCP, templates (paid plans). |
| `packages/opencode-core` | S0 | Vendored OpenCode harness, renamed to H1BOT. Self-contained bun workspace. |

`packages/opencode-core` is deliberately **not** a member of the root workspace: it
has its own lockfile, catalog and build. See `docs/VENDORING.md`.

## Docs

- `docs/ARCHITECTURE.md` — system structure and boundaries.
- `docs/PRD.md` — product requirements, plans and limits.
- `docs/PROGRESS.md` — per-session status.
- `docs/design.md` — visual design spec (source of the tokens).
- `docs/VENDORING.md` — what was kept, dropped, renamed and patched.
- `docs/CONTRACT-REQUESTS.md` — how to ask for a change to frozen contracts.
- `CHECKLIST.md` — every item, by session.
- `OWNERSHIP.md` — directory → session map and branch convention.

## Toolchain

- [Bun](https://bun.sh) 1.4.4 is the workspace package manager and test runner.
- TypeScript 5.x for `typecheck`/`build` (types-first packages emit nothing).
- oxlint for linting.

## Commands

```bash
bun install              # root workspace only (not packages/opencode-core)
bun run build            # every root package
bun run typecheck        # every root package
bun run test             # every root package (bun test)
bun run lint             # oxlint
bun run check            # lint + typecheck + test
```

Per package:

```bash
bun run --filter @h1bot/contracts test
```

Vendored harness (separate workspace):

```bash
cd packages/opencode-core
bun install
bun run typecheck
```

## Working in parallel

Each session works in its own git worktree and branch (see `SESSION-PROMPTS.md`).
Edit only the directories you own. `packages/contracts` is frozen: file a request in
`docs/CONTRACT-REQUESTS.md` and use a mock until S0 lands the change. Root config
(`package.json`, `tsconfig.base.json`, `.oxlintrc.json`) is S0-owned.

## Security and privacy

- Your model key lives in the OS credential store, never in logs or the repo.
- The local API binds to loopback only and requires a per-launch token.
- No telemetry, share links, update checks, remote config or remote catalog fetches
  are enabled by default. See `docs/VENDORING.md` for the exact patches and the
  environment variables that re-enable each one intentionally.

## License

MIT. H1BOT is based on OpenCode (https://github.com/anomalyco/opencode), also MIT.
The original copyright notice is preserved in `LICENSE`; see `NOTICE` and
`vendor/UPSTREAM.md` for attribution and the vendored commit SHA.
