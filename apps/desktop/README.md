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
belongs to S9. Placeholder URLs live only in `src/renderer/config/links.ts`; device
pairing codes come from `POST /devices/pairing-codes` via
`src/renderer/data/pairing-client.ts` (an `InMemoryPairing` mock until S7).
Bot, thread and routine data is explicitly mocked in
`src/renderer/data/mock-workspace.ts`; tasks, approvals and secrets use the real
in-memory ports. Do not edit root config or `packages/contracts` (file a request in
`docs/CONTRACT-REQUESTS.md` instead).

## Window animation

The open/close moment is renderer-side only:

- `src/renderer/components/window/WindowShell.tsx` sets `data-motion="opening"`,
  `"idle"` or `"closing"` on the window element. Timers flip opening to idle after
  460 ms and closing to the closed card after 320 ms.
- `src/renderer/styles/app.css` maps those states to `window-open`
  (`opacity` 0 → 1, `translateY(14px) scale(0.94)` → none, 460 ms
  `cubic-bezier(0.2, 0.7, 0.2, 1)`) and `window-close` (to `opacity` 0,
  `translateY(10px) scale(0.96)`, 320 ms ease-in). Only `opacity` and `transform`
  animate, so the motion stays on the compositor.
- `prefers-reduced-motion: reduce` starts in `idle`, closes synchronously, and the
  stylesheet removes both animations.

This is **in-window CSS only**. It scales and fades the renderer's own window-shaped
surface inside an already visible native window. It does not move, resize, reveal or
vibrancy-tint the OS window, and it does not animate the native traffic lights.

A native window-level version would need the desktop shell (S9), not more renderer
CSS: a preload/main-process API (for example `window.h1bot.window.reveal()` /
`dismiss()`), a `BrowserWindow` created with `show: false` plus the platform
transparency/vibrancy options, an IPC round-trip the renderer awaits before it swaps
screens, a close handshake that lets the 320 ms close animation finish before
`win.close()`, and forwarding of the OS reduced-motion setting to the renderer. That
version is deliberately not built here.

### Reviewing the animation

In `bun run dev`, a **Motion preview** rail sits at the bottom-right of the window:

- **Replay open animation** re-runs the 460 ms open.
- **Replay close animation** re-runs the 320 ms close and lands on the closed card;
  **Reopen window** brings the workspace back.

The rail renders only while `import.meta.env.DEV` is true and is stripped from
production builds. Under reduced motion the buttons still work but there is no visible
animation, which is the point.

## Placeholder URLs

`src/renderer/config/links.ts` is the single source for every URL that leaves through
`DesktopDeps.openExternal`: website, pricing, download, account, computers and the
pairing page. S7 (with S1/S9 for the published pages) replaces that file in one place;
no other renderer module contains an `https://` literal.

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
