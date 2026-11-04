# Desktop app (apps/desktop)

- **Owner session:** S3 (shell by S9)
- **Checklist items:** D1–D14, G1, G2 (UI side)

## Purpose
Desktop application. Reuses the vendored Electron desktop from packages/opencode-core (framework preserved); S3 owns renderer UI, S9 owns packaging. UI talks to the runtime only through RuntimePort.

## Status
S3 renderer UI is implemented against ports and mocks:

- Three-pane workspace (bots, thread, live view/routines), Mac-style window shell and motion.
- Sign-in, device authorization, workspace, plan/trial/expiry and offline/lease states.
- Bot management (create, edit, delete, limits), new-task dialog, standing instructions.
- Composer with attachments, approval prompts, command palette, settings (keys through `SecretsPort`).
- Keyboard shortcuts: `Ctrl/Cmd+K`, `Ctrl/Cmd+N`, `Ctrl/Cmd+,`, `F6`/`Shift+F6`, `Esc`.

The runtime is still the in-memory mock (`InMemoryRuntime`) until S7 merges; packaging
belongs to S9. Account/pairing links in `src/renderer/lib/links.ts` are placeholders.
Bot, thread and routine data is explicitly mocked in
`src/renderer/data/mock-workspace.ts`; tasks, approvals and secrets use the real
in-memory ports. Do not edit root config or `packages/contracts` (file a request in
`docs/CONTRACT-REQUESTS.md` instead).

## Dev preview states
`bun run dev` and append `?preview=<name>`:

`workspace`, `trial`, `trial-ended`, `free`, `offline`, `lease-expired`, `empty`,
`device`, `signin:offline`. Any other value falls back to the signed-in workspace.

## Commands
```bash
bun run --filter @h1bot/desktop-app dev
bun run --filter @h1bot/desktop-app build
bun run --filter @h1bot/desktop-app typecheck
bun run --filter @h1bot/desktop-app test
bun run --filter @h1bot/desktop-app lint
```
