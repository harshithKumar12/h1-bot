# Desktop app (apps/desktop)

- **Owner session:** S3 (shell by S9)
- **Checklist items:** D1–D14, G1, G2 (UI side)

## Purpose
Desktop application. Reuses the vendored Electron desktop from packages/opencode-core (framework preserved); S3 owns renderer UI, S9 owns packaging. UI talks to the runtime only through RuntimePort.

## Status
S3 renderer UI is implemented against ports; the desktop theme is specified in
[`docs/design-desktop.md`](../../docs/design-desktop.md):

- Three-pane workspace (bots rail, thread with task strip, bot tools pane) with
  Mac-style window chrome and motion.
- Sign-in, device authorization, workspace, plan/trial/expiry and offline/lease
  states, plus a blocking startup error page.
- Bot management (create, edit, delete, limits), new-task dialog, standing
  instructions.
- Composer with attachments, approval prompts, command palette, settings
  (endpoint config locally, keys through `SecretsPort`).
- Keyboard shortcuts: `Ctrl/Cmd+K`, `Ctrl/Cmd+N`, `Ctrl/Cmd+,`, `F6`/`Shift+F6`, `Esc`.

Boot talks to the real local service through `src/bridge/live.ts`: the account,
entitlement, bots, tasks, events, routines, tasks/approvals, secrets and pairing
codes all come from the local API. There is no mock fallback — if the service is
missing or does not answer, the window blocks with Retry and a redacted
diagnostics export. Sample data exists only in
`src/renderer/data/mock-workspace.ts`, loaded by tests and by the dev preview
switch below.

Packaging, signing and the update feed are S9's; see `RELEASE.md`. Placeholder
URLs live only in `src/renderer/config/links.ts`; device pairing codes come from
`POST /devices/pairing-codes` via `src/renderer/data/pairing-client.ts`.
Do not edit root config or `packages/contracts` (file a request in
`docs/CONTRACT-REQUESTS.md` instead).

## Window animation

The window moment (D5) has two layers:

- **Packaged app (S9).** `src/shell/main.mjs` creates the `BrowserWindow` hidden
  and animates the real OS window: `src/shell/window-motion.ts` scales the native
  bounds from `0.94` and fades opacity in over 460 ms
  (`cubic-bezier(0.2, 0.7, 0.2, 1)`), anchored at `50% 46%`, and closes to
  `0.96` / opacity 0 in 320 ms ease-in. The renderer asks for it through the
  sandboxed `window.h1bot` bridge (`src/renderer/shell/native-window.ts`), and the
  main process runs a close handshake so Alt+F4 / Cmd+W waits for the animation.
  `main.mjs` reads the OS reduced-motion setting (`nativeTheme`) at request time.
- **Browser / tests (fallback).** Without the bridge, `WindowShell.tsx` sets
  `data-motion="opening"`, `"idle"` or `"closing"` and `app.css` maps those to
  `window-open` / `window-close` with the same timings and curve, scaling the
  renderer's window-shaped surface inside the page. Only `opacity` and
  `transform` animate, so the motion stays on the compositor.
- `prefers-reduced-motion: reduce` starts in `idle`, closes synchronously, and the
  stylesheet removes both animations.

In the packaged app the native animation is the only one that runs: an inner CSS
copy would scale a surface inside an already-animating OS window. The bridge is
also the boundary for the deep-link hand-off and update status; see
`RELEASE.md`.

### Reviewing the animation

In `bun run dev`, a **Motion preview** rail sits at the bottom-right of the window:

- **Replay open animation** re-runs the 460 ms open.
- **Replay close animation** re-runs the 320 ms close and lands on the closed card;
  **Reopen window** brings the workspace back.

The rail renders only while `import.meta.env.DEV` is true and is stripped from
production builds. It always exercises the CSS fallback; `bun run dev:app` runs
the native shell and loads the Vite server on `:5273`, so start `bun run dev` in
another terminal. Under reduced motion the buttons still work but there is no
visible animation, which is the point.

## Placeholder URLs

`src/renderer/config/links.ts` is the single source for every URL that leaves through
`DesktopDeps.openExternal`: website, pricing, download, account, computers and the
pairing page. S7 (with S1/S9 for the published pages) replaces that file in one place;
no other renderer module contains an `https://` literal.

## Dev preview states

`bun run dev` renders the real service. Append `?preview=<name>` to load the
sample workspace instead; without a value the renderer stays live:

`workspace` (or `approval`), `empty`, `trial`, `trial-ended` (or `expired`),
`free`, `offline`, `lease-expired`, `device`, `signed-out`, and any
`signin:<state>` (`idle`, `waiting_for_browser`, `email_unverified`, `pairing`,
`success`, `browser_failed`, `timed_out`, `device_limit`, `trial_unavailable`,
`offline`). An unknown value is ignored and the live service is used.

The preview module is imported dynamically and only when `import.meta.env.DEV`
is true, so production builds never contain the fixtures. The dev server also
aliases `node:crypto` to `src/renderer/dev/node-crypto.ts` because the contracts
mock doubles import it and the renderer runs in a browser context.

## Commands
```bash
bun run --filter @h1bot/desktop-app dev
bun run --filter @h1bot/desktop-app dev:app
bun run --filter @h1bot/desktop-app build
bun run --filter @h1bot/desktop-app typecheck
bun run --filter @h1bot/desktop-app test
bun run --filter @h1bot/desktop-app lint
```

`package`, `package:win` and `package:mac` build installers into
`dist/installers`; the channels, secrets and download-hosting wiring are in
[`RELEASE.md`](./RELEASE.md).
