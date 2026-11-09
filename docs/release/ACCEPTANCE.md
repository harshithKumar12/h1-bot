# Manual acceptance checklist (release candidate)

Owner: S10. Run this against a **packaged** build, not `bun run dev`. Record one
row per OS in §9. Every step is pass/fail with evidence attached; "looks fine" is
not evidence.

Artifact sources:

| OS | How to get the build | Signed? |
|---|---|---|
| Windows | `bun run --cwd apps/desktop package:win` (channel `dev`) | **No** — see `docs/release/RELEASE.md` §1 |
| macOS | `.github/workflows/release-desktop.yml` (job `macos`) → artifact `h1bot-macos` | Only if `MACOS_CERTIFICATE` is configured; otherwise unsigned |

---

## 0. Known blocker — read before you start

The packaged shell (`apps/desktop/src/shell/main.mjs`) does **not** start the
local runtime server and does not write the `__H1BOT_LOCAL_SERVER__` global that
`apps/desktop/src/renderer/main.tsx` reads. Without that global the renderer
falls back to `createDesktopDeps()` — the mock workspace.

Consequences for this checklist:

- Steps 1–4 (install, launch, sign in, deep link) exercise the real shell.
- **Steps 5 and 6 (run a task, kill and resume) cannot pass on a packaged build
  until the packaged shell starts and wires the runtime server.** Expect the UI
  to show mock data and a task that never touches SQLite. Record the failure with
  the evidence asked for below; it is a release blocker, not a tester mistake.
- Step 7 (update check) is shell-only and can pass.

To verify steps 5–6 today, run the runtime server yourself and inject the target
(the same contract the shell must implement):

```bash
# terminal 1 — real server, real SQLite. H1BOT_DEV_ENV=1 makes it read the
# repo .env (API_KEY / BASE_URL / MODEL_NAME, see docs/SMOKE.md); without it the
# model key must already be in the OS credential store.
# Run from the repo root.
H1BOT_DATA_DIR="$HOME/.h1bot-qa" H1BOT_DEV_ENV=1 bun -e "
import { startLocalServer } from './packages/runtime-server/src/index.ts'
const handle = await startLocalServer()
console.log(JSON.stringify({ url: handle.url, token: handle.token }))
await new Promise(() => {})
"

# terminal 2 — dev renderer with the injected target
#   take url + token from terminal 1, then in the devtools console:
#   globalThis.__H1BOT_LOCAL_SERVER__ = { url, token }
#   and reload.
```

That proves the runtime, not the packaged hand-off. The packaged hand-off is what
the release gate needs.

---

## 1. Install

### 1.1 macOS (`.dmg`)

1. Double-click the `.dmg`, drag **H1BOT** to `/Applications`.
2. Unsigned build only: clear quarantine, then open.

   ```bash
   xattr -dr com.apple.quarantine "/Applications/H1BOT.app"
   open "/Applications/H1BOT.app"
   ```

   If macOS still refuses, use **System Settings → Privacy & Security → Open
   Anyway** (this is the expected unsigned-app path; a signed + notarized build
   must not need it).
3. Confirm the protocol handler is registered:

   ```bash
   /usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "/Applications/H1BOT.app/Contents/Info.plist"
   ```

**Expected:** app in `/Applications`, `CFBundleURLSchemes` contains `h1bot`.
**Evidence:** `codesign -dvv "/Applications/H1BOT.app"` output (Authority lines or
"unsigned"), screenshot of the Finder copy.

### 1.2 Windows (`.exe`)

1. Run `h1bot-0.0.0-windows-x64.exe`. Unsigned build: SmartScreen → **More info →
   Run anyway**.
2. Keep the default per-user install location (no admin prompt).
3. Confirm the protocol handler:

   ```powershell
   Get-ItemProperty 'HKCU:\Software\Classes\h1bot\shell\open\command'
   ```

**Expected:** one command value pointing at the installed `H1BOT.exe` under
`%LOCALAPPDATA%`, with `"%1"` appended.
**Evidence:** `Get-AuthenticodeSignature` on the installed exe (`NotSigned` for a
dev build), screenshot of the SmartScreen prompt and the install directory.

---

## 2. Launch

1. Launch from the OS (Start Menu / Applications), not from a terminal.
2. Watch the window motion for the first 500 ms.
3. Leave the app idle for 30 s.

**Expected:**
- Window opens at a remembered size/position (first run: centred), scale/fade-in
  over ~460 ms; no white flash and no OS move/resize.
- Window close button animates out (~320 ms) and quits; relaunch remembers bounds.
- `prefers-reduced-motion` (System Settings → Accessibility → Display → Reduce
  motion on macOS; Settings → Accessibility → Visual effects on Windows) makes
  the window appear/disappear without the scale animation.
- No devtools window, no "Electron" default menu, no unhandled-rejection dialog.
- Close with Alt+F4 (Windows) or Cmd+W (macOS) — it must quit cleanly, not hide.

**Evidence:** 5–10 s screen recording of launch + close, and the app log if any
error banner appears.

---

## 3. Sign in

Preconditions: a running control-plane API and the website configured with its
URL (`VITE_API_BASE_URL`), or a staging account.

1. Press **Ctrl/Cmd + ,** or use the sign-in screen → **Sign in in browser**.
2. In the browser: sign up with a fresh email, then return to the app.
3. Open the account area in the app.

**Expected:**
- Sign-up starts a 10-day trial; the app shows the trial state and the plan.
- A device row is created for this computer.
- Signing out revokes only this session; the old token returns 401 on the next API
  call and the app returns to the sign-in screen.
- No API/service key is ever rendered in the UI or the app log.

**Evidence:** screenshot of the trial banner and account panel; the session/device
count from the website account page. If the app is showing mock data, record that
here (it is the §0 blocker).

---

## 4. `h1bot://` deep-link pairing

1. Website → account → **Add computer** → mint a pairing code.
2. Click the `h1bot://pair?code=XXXXXXXXXX` link (or paste it in the address bar).
3. Approve the OS prompt ("Open H1BOT?") the first time.
4. In the app, confirm the device screen shows **that** code.
5. Click **Pair**.
6. Negative cases:
   - `h1bot://pair?code=` (empty)
   - `h1bot://pair?code=ABC&token=secret`
   - `h1bot://evil?code=ABC`
   - `h1bot://pair?code=` with a code that was already used

**Expected:**
- The app opens/focuses on the device screen with the handed-off code, **without
  minting a new one**; it does not contain a session token in the URL.
- Pairing succeeds once; the device appears on the website account page.
- Every negative case is ignored or reported invalid; a token in the URL is never
  accepted.
- With the app already running, a second link focuses the existing window
  (`second-instance` on Windows/Linux, `open-url` on macOS) instead of starting a
  second app.

**Evidence:** screen recording of browser → app hand-off; screenshot of the
device row on the website; screenshots of the negative cases.

---

## 5. Run a task

Preconditions: real control plane + real local server (see §0), and a model key.

1. Settings → **Model key**: paste a DeepSeek key. It must be write-only — the
   field clears and the value is never shown again.
2. Create a bot with a workspace folder.
3. Create a task with two todos that each require a tool call (for example "write
   `notes.md` with one line" and "append a second line").
4. Start the task and watch the live panel.
5. When the approval prompt appears, read it and approve it.

**Expected:**
- The todo list advances live (`step.start`, `tool.call`, `tool.result`,
  `agent.message` events in the thread/history).
- The approval describes the tool, the target path and the hashed input; denying
  it stops the step and the task reports the classification.
- `notes.md` exists in the bot's workspace folder with two lines.
- The task reaches `done` and the bot returns to idle.
- No key appears in the thread, live view, logs, diagnostics export or SQLite
  (`strings ~/.h1bot/h1bot.db | grep sk-` returns nothing).

**Evidence:** screenshots of the live panel before/after the approval; a copy of
`notes.md`; the task event list; the diagnostics export.

---

## 6. Kill and resume

Do this **while a step is running** (or while an approval is pending), after the
first todo has committed a tool effect.

1. Note the task id and the state (`running` / `waiting_approval`).
2. Kill the app hard — not a normal quit:
   - macOS: `pgrep -fl H1BOT` then `kill -9 <pid>`
   - Windows: `taskkill /IM "H1BOT.exe" /F`
3. Confirm the process is gone and `~/.h1bot/local-server.lock` still exists.
4. Relaunch the app.
5. Let it boot for 30 s; open the task and the diagnostics view.

**Expected:**
- Boot reclaims the stale lease, reports the task as resumable and auto-resumes
  it once (`H1BOT_AUTO_RESUME` defaults on).
- The interrupted step resumes from its checkpoint (`step.start {resumed:true}`),
  the first todo is **not** re-run, and the already-committed tool effect is not
  applied twice (the idempotency key holds).
- `notes.md` still has exactly the expected lines — no duplicated append.
- Event history contains `stale_process_recovered` after the restart.
- If the step needed approval, it asks again; the old approval cannot be replayed.

**Evidence:** the task id, a screenshot of the state before the kill, the
diagnostics export after resume, and the exact file contents in the workspace.
Data files: `~/.h1bot/h1bot.db` (macOS/Linux) or
`%USERPROFILE%\.h1bot\h1bot.db` (Windows); copy it before and after the kill.

---

## 7. Update check

1. Build and install version **N** (channel `dev`).
2. Bump `apps/desktop/package.json` to **N+1** and rebuild. electron-builder writes
   the feed files next to the installers: `dev.yml` (Windows) and `dev-mac.yml`
   (macOS).
3. Serve the installers and the feed over plain HTTP:

   ```bash
   cd apps/desktop/dist/installers
   python3 -m http.server 8080
   ```

4. Launch the installed **N** with the check forced on:

   ```bash
   # macOS: launch the binary directly so the shell environment is inherited
   H1BOT_UPDATES=1 H1BOT_UPDATE_URL=http://127.0.0.1:8080 \
     "/Applications/H1BOT.app/Contents/MacOS/H1BOT"

   # Windows (launch from a command prompt, not the Start Menu shortcut)
   set H1BOT_UPDATES=1
   set H1BOT_UPDATE_URL=http://127.0.0.1:8080
   "%LOCALAPPDATA%\Programs\H1BOT\H1BOT.exe"
   ```

   Dev builds do not check unless `H1BOT_UPDATES=1`; the first check is ~10 s
   after launch, then every 6 h.

5. Watch the HTTP server log and the app's update status / Settings panel.

**Expected:**
- Requests for `dev.yml` / `dev-mac.yml` appear about 10 s after launch.
- The app reports "update available" for N+1 and downloads it; installing happens
  on quit (or from the update action).
- A **beta/prod** build with an unsigned feed is refused (see
  `docs/release/RELEASE.md` §1.4); that refusal is the pass condition there.
- With the version still `0.0.0` no update can ever be offered — bump the version
  first.

**Evidence:** HTTP access-log lines with timestamps, the update-status screenshot,
and the installed version after the update.

---

## 8. Uninstall / cleanup

- macOS: quit, move the app to Trash, delete `~/.h1bot`. Confirm the `h1bot://`
  handler is gone (`open "h1bot://pair?code=X"` → no handler found).
- Windows: Apps & features → H1BOT → uninstall. Confirm `HKCU:\Software\Classes\h1bot`
  is gone and app data under `%USERPROFILE%\.h1bot` is kept (by design) — delete
  it manually for a clean re-test.

**Expected:** no orphaned protocol handler, no leftover local-server process, no
`.lock`/descriptor file that blocks the next install.

---

## 9. Result log

Copy this table into the PR for each run.

| # | Check | macOS | Windows | Evidence link | Notes |
|---|---|---|---|---|---|
| 1 | Install (unsigned bypass documented) | | | | |
| 1b | Protocol handler registered | | | | |
| 2 | Launch + native motion + clean quit | | | | |
| 3 | Sign in, trial, device row | | | | |
| 4 | `h1bot://` pairing + negatives | | | | |
| 5 | Task runs, approval, file written | | | | §0 blocker |
| 6 | Hard kill, resume, no duplicate effect | | | | §0 blocker |
| 7 | Update check against local feed | | | | |
| 8 | Uninstall | | | | |

Tester: __________  Date: __________  Build (hash/version/channel): __________

---

## 10. Gate

Ship only when, for both OSes:

- Steps 1–4, 7, 8 pass;
- steps 5–6 pass with the **packaged** build (the §0 blocker fixed), not with a
  manually injected server;
- the installer is signed for `beta`/`prod` (`Get-AuthenticodeSignature` →
  `Valid`; `codesign` shows a Developer ID Authority and a notarization ticket
  with `stapler validate`);
- and `docs/qa/RELEASE-CANDIDATE.md` has been updated with this run.
---

# Desktop release acceptance (L4)

This document records what was actually executed against a packaged Windows
installer on 2026-11-09, what passed, and what could not be verified because it
depends on a live control plane. Evidence lives in `docs/release/evidence/`.

Status: **partially accepted — installable and verified, full journey blocked**.

The installer boots the bundled local runtime and renders the real UI. Sign-in
/ pairing / bot / task are blocked by the control plane not being reachable from
this machine. K1–K8 are verified at the levels noted below (K2 macOS is
implementation + tests only, K7 design inspection, K8 without a signed-in user);
Q8 stays unticked.

---

## What was built

| Field | Value |
|---|---|
| Artifact | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | 170,391,680 bytes (162.5 MB) |
| SHA-256 | `09D17A8EFAE972407DD9FAF8F01CD30D9E881D62C224178076926C0106D4B241` |
| Product / file version | H1bot / `0.0.0` (unsigned local build) |
| Channel | `dev` (`H1BOT_CHANNEL` unset) |
| Electron | 44.9.1 |
| Bundled runtime | Bun 1.4.4, `h1bot-runtime.exe`, bundle 141.6 MB |
| Runtime manifest | `version: 0.0.0`, `builtAt: 2026-11-09T05:17:39.902Z`, entry `packages/harness-adapter/src/core/server.js` |
| Build-time URLs | `https://api.h1bot.app`, `https://h1bot.app` |
| Installer ProductName | H1bot |
| Exe ProductName / FileDescription | H1bot / H1bot |

**Previous artifact** `9D87614B…` (162.4 MB) is superseded by the above.

---

## Verified checklist

### K1 — Windows installer ✅
Silent install to `D:\Temp\h1bot-accept3` exits 0. Output:
`H1bot.exe` (246 MB) and `Uninstall H1bot.exe`. Desktop and Start Menu shortcuts
both resolve to `D:\Temp\h1bot-accept3\H1bot.exe`. Exe icon is extractable
(32×32 via `Icon.ExtractAssociatedIcon`).

### K2 — macOS native traffic lights ✅ (implementation + tests only; not runnable on Windows)
`macintosh.ts` sets `titleBarStyle: 'hiddenInset'`; the injected CSS hides
`.traffic` and reserves 40 px. Tests confirm the CSS produces the correct
DOM state. Cannot be run on this Windows host.

### K3 — Exact product name `H1bot` everywhere ✅
- `index.html` `<title>H1bot</title>`
- Installer ProductName: H1bot (confirmed via `FileVersionInfo`)
- Exe ProductName: H1bot
- Desktop shortcut target: `…\H1bot.exe`
- Start Menu shortcut target: `…\H1bot.exe`
- CDP: `document.title = "H1bot"`, `nativeWindowControls = {…}`
- Rendered window: title bar reads `H1bot`

### K4 — Generated `.ico` / `.icns` / tray icons ✅
`bun run icons` in `apps/desktop` generated from `assets/brand/app-icon.png`
(1024×1024, maroon `#2E0A0E` square with brand mark centred):

| File | Format | Sizes |
|---|---|---|
| `resources/icon.png` | PNG | 1024×1024 |
| `resources/icon.ico` | ICO | 16, 24, 32, 48, 64, 128, 256 (7 entries) |
| `resources/icon.icns` | ICNS | 16, 32, 64, 128, 256, 512, 1024 (7 PNG entries) |
| `resources/taskbar.png` | PNG | 256×256 |
| `resources/tray.png` | PNG | 32×32 |
| `resources/tray@2x.png` | PNG | 64×64 |

The script fails loudly when `assets/brand/app-icon.png` is missing, leaving any
prior icon files in place. The source `app-icon.png` was produced by compositing
`assets/brand/logo-circled.png` (784×1168, white circle + "h1bot." mark) onto
a `#2E0A0E` square, scaled to 1024×1024.

### K5 — Transparent Windows title bar with white symbols ✅
`titleBarStyle: 'hidden'` + `titleBarOverlay: {color: 'rgba(0,0,0,0)',
symbolColor: '#FCFFFF', height: 40}`. The strip is transparent; the page body
paints it maroon (`--maroon-900` = `#2E0A0E`). Native minimize/maximise/close
symbols are white. UIA confirms 3 `WinCaptionButton` controls, `offscreen=false`
for all. Pixel scan of the overlay strip: RGB ≈ (44, 10, 14) = `#2C0A0E` ≈
`#2E0A0E` (slight darkening from JPEG). Fake dots: 0 matching pixels for any of
the three macOS colours (R≥249/G≥188/B≥64). Injected CSS hides `.traffic`,
reserves `--h1bot-titlebar-height: 40px` as `padding-top`, adds
`#h1bot-titlebar-drag` as an inert drag region.

### K6 — Packaged app runs the local runtime, no mock fallback ✅
CDP (port 9333) on a freshly installed launch:
```
{"title":"H1bot","href":"http://127.0.0.1:57240/","platform":"win32",
 "nativeWindowControls":{"overlay":true,"inset":false,"height":40},
 "dragStrip":true,"stagePaddingTop":"40px","traffic":"none",
 "localServer":true,"packaged":true}
```
- `localServer=true` + `packaged=true` → renderer connected to the real local
  server, not the mock workspace.
- `__H1BOT_PACKAGED__` gate: the mock workspace (`createDesktopDeps`) is never
  called in a packaged build.
- `GET /api/bootstrap` → 200, `accountId: null`, `plan.error.code:
  control_plane_unconfigured` — the real runtime, not mock data.
- `POST /api/pairing-code` → 409 `control_plane_unconfigured` (correct: no
  `H1BOT_CONTROL_PLANE_TOKEN`).
- `POST /api/bots` → 403 (correct: device not paired).
- Instance lock held, heartbeat running.

### K7 — Blocking error when the local server fails ✅ (design verified)
`main.mjs` replaces the window with the error page on `IPC.startupFailed`. The
mock workspace has a startup-error guard in `main.tsx` that prevents it from
rendering in a packaged build. The actual failure path cannot be exercised
without breaking the server deliberately — the code path is verified by
inspection (`ipcMain.on(IPC.startupFailed, ...)` sets `startupFailure`, which
the `App` component handles via `desktopDeps.startupFailed`).

### K8 — Relaunch resumes state ✅ (limited)
`evidence/step-07-kill-relaunch.md`: hard-kill both processes → database stays
at 176,128 bytes → relaunch starts a new server on a new port → CDP probe is
byte-identical to the first launch. Task resumption after a crash (Q1) needs a
paired account and a model key and stays open.

### Q8 — macOS traffic lights not tested ❌
Not runnable on this Windows host. Implementation verified by unit tests:
`windowControlsCss` hides `.traffic`, reserves `--h1bot-titlebar-height: 40px`,
adds the drag strip. macOS path in `main.mjs` uses `titleBarStyle:
'hiddenInset'` (native traffic lights drawn by the OS over the page content).

---

## Evidence index

| File | Shows |
|---|---|
| `evidence/step-05-windows-overlay.png` | Screenshot: H1bot window with maroon strip, native caption buttons |
| `evidence/step-05-windows-overlay.txt` | UIA output: window title `H1bot`, `Chrome_WidgetWin_1`, 3 `WinCaptionButton` all visible, fake-dot pixel scan all 0, strip RGB ≈ (44,10,14) |
| `evidence/step-06-packaged-local-api.md` | Local API responses (bootstrap 200, pairing 409, bots 403, health 200) and CDP preload surface for the packaged build |
| `evidence/step-07-kill-relaunch.md` | Kill/relaunch: DB survives hard kill, fresh server + port, identical preload surface |
