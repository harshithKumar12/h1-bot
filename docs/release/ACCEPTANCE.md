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

Status: **partially accepted**. The installer boots the bundled local runtime
and renders the real UI; the sign-in / pairing / bot / task half of the journey
is blocked, so `K6` and `Q8` stay unticked in `CHECKLIST.md`.

## What was built

| Field | Value |
|---|---|
| Artifact | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | 170,340,610 bytes (162.4 MB) |
| SHA-256 | `9D87614B9F6AF7174CCBE92CB848519D8F1B8DDC9C44EE040ED11CEC31A50A8C` |
| Product / file version | H1BOT Dev / `0.0.0` (unsigned local build) |
| Channel | `dev` (`H1BOT_CHANNEL` unset) |
| Electron | 44.9.1 |
| Bundled runtime | Bun 1.4.4, `h1bot-runtime.exe`, bundle 141.6 MB |
| Runtime manifest | `version: 0.0.0`, `builtAt: 2026-11-09T05:17:39.902Z`, entry `packages/harness-adapter/src/core/server.js` |
| Build-time URLs | `https://api.h1bot.app`, `https://h1bot.app` (`dist/shell/build-config.json`) |

Packaged layout under `<install>/resources`:

```
app-update.yml
app.asar                 # shell + renderer + startup-error.html
elevate.exe
renderer/                # index.html + assets, served by the sidecar
runtime/                 # h1bot-runtime.exe, node_modules/, manifest.json
```

`default_app.asar` is absent, confirming the artifact was not built from a
contaminated Electron distribution.

## Environment

| Field | Value |
|---|---|
| OS | Windows 10.0.26300, x64 |
| Host | `LAPTOP-BPHDFPIV` |
| Install directory | `D:\Temp\h1bot-accept` |
| Data directory | First build: `%APPDATA%\@h1bot\desktop-app` (`h1bot.db`, `local-server.json`). Follow-up build: `%APPDATA%\ai.h1bot.desktop.dev` (see below). |
| Install mode | NSIS `/S /D=D:\Temp\h1bot-accept` (per-user, silent) |

## Journey

The acceptance journey is: install and launch → local server comes up → failure
handling → sign in → pair this computer → create a bot and run a task.

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Install the `.exe` and launch it. The window opens with the real renderer, not a blank page or sample data. | **PASS** | `evidence/step-01-first-launch.png` |
| 2 | The bundled local server starts as a child process, reports `ready`, writes the descriptor, serves the UI and answers the token-gated API. | **PASS** | server-level table below |
| 3 | With `resources/runtime` removed, launch shows the startup-error screen and never falls back to mock data. | **PASS** | `evidence/step-02-runtime-missing.png` |
| 4 | Sign in through the browser (account + trial). | **BLOCKED** | see blockers |
| 5 | Pair this computer with a one-time code. | **BLOCKED** | see blockers |
| 6 | Create a bot, give it a task, and watch a todo-driven run. | **BLOCKED** | see blockers |

### Step 1 — first launch

The installed app opened a `H1Bot` window (not the error page). The renderer is
the production bundle served by the sidecar on `http://127.0.0.1:<port>/`; it
shows the sign-in landing screen:

- headline "Sign in to keep your agents working";
- the 10-day free-trial badge;
- the note that sign-in opens the browser and pairs this computer.

This proves the whole local pipeline in a packaged build: shell → spawn →
`ready` handshake → descriptor → renderer fetch → authenticated
`GET /api/bootstrap` → UI. A mock-only build could not produce this screen while
also answering `/api/health` with a real pid and token.

### Step 2 — local server and API

The descriptor at `%APPDATA%\@h1bot\desktop-app\local-server.json` contained a
real `url`, `port`, `token` and `pid`. Checks were made from PowerShell against
that live server:

| Check | Result |
|---|---|
| `GET /` | `200`, `text/html; charset=utf-8`, 505 bytes |
| `GET /api/health` with `Authorization: Bearer <token>` | `200`; `ok: true`, live pid/port/uptime, lock held |
| `GET /api/health` without a token | `401` |
| `GET /api/bootstrap` with token + `Origin` + fetch metadata | `200` |
| `GET /api/bootstrap` with token but no browser headers | `200` |
| `GET /api/config` with token | `200` |
| Bootstrap links | `https://h1bot.app`, `https://h1bot.app/pricing`, `/download`, `/account`, `/account/computers`, `/device` |
| Bootstrap account | empty profile, `plan.accountId: null` (not signed in) |

The UI route serves `index.html` on the document path, hashed assets with
`text/javascript`, the SPA shell for extension-less client routes, `404` for a
missing asset, and never serves a file outside the renderer directory. Six tests
in `packages/runtime-server/test/ui.test.ts` cover that route.

Process state during the pass: one `H1BOT Dev` group and one
`h1bot-runtime` child alive; the child is a separate process, as designed.

### Step 3 — failure path

`resources/runtime` was renamed to `runtime.hidden` and the app relaunched:

- window title: `H1BOT could not start`;
- main-process stderr: `[h1bot] the local server could not start`;
- the window showed `startup-error.html` with the heading "The local server did
  not start", the line "the app never falls back to sample data", the redacted
  supervisor log, and the "Try again" / "Save diagnostics…" actions.

Renaming the directory back and relaunching produced a normal window and a new
live server on a new port, so the failure is recoverable and not sticky.

The error page's log line contained only `removed a stale descriptor from pid …`
or `local server ready on port …`; no token or API key was present.

## Defects found and fixed during acceptance

1. **Renderer on `file://` was refused by the local API.** The guard rejects
   opaque origins and CORS preflights, so a `file://` window could not call the
   API at all. Fixed by serving the built UI from the sidecar on `/`, so the
   document and the API share one origin (`packages/runtime-server/src/server.ts`,
   `rendererDir` in `config.ts`).
2. **Chromium omits `Origin` on same-origin GET/HEAD.** Even with a shared
   origin, `GET /api/bootstrap` returned `403 invalid_origin` because the guard
   requires an `Origin` header whenever `sec-fetch-site` is present. The guard's
   rule is intentional and covered by
   `packages/safety/test/local-api-guard.test.ts:177`, so the shell restates the
   origin instead (`session.defaultSession.webRequest.onBeforeSendHeaders` in
   `main.mjs`, local-server URLs only).
3. **`extraResources` dropped `runtime/node_modules`.** electron-builder's
   default filters exclude that directory name, so `ws` and the PTY packages
   were missing and the sidecar could not start. Fixed by listing
   `build/runtime/node_modules` explicitly in `electron-builder.config.ts`.
4. **`default_app.asar` leaked into the build.** Packaging from a raw
   `node_modules/electron/dist` copied Electron's default app alongside the app.
   Fixed by packaging from a cleaned copy with `default_app.asar` removed; the
   shipped `resources` list above is from the clean build.
5. **The spawned sidecar cannot read the asar.** The renderer therefore ships
   twice: inside `app.asar` for the window and as `extraResources/renderer` for
   the child process.

## Blockers (why steps 4–6 and K6/Q8 are open)

- `apps/api` is not configured for this environment:
  `POST /api/pairing-code` returns `control_plane_unconfigured`, and bootstrap
  reports `accountId: null`. There is no account, entitlement or device to sign
  in or pair against, and no model key to run a task with.
- The desktop sign-in path in this build is a staged animation
  (`apps/desktop/src/renderer/App.tsx:114`, state advances on timers to
  `workspace`), not a round trip through the control plane. Completing steps 4–6
  honestly therefore needs product work in the renderer, not only a live API.
  That file is owned by another session and was not changed beyond the
  packaged-vs-mock gate.

Consequently `K6` (packaged installer boots the real local runtime) and `Q8`
(real six-step journey) stay unticked until the control plane is configured and
the renderer's sign-in is wired to it.

## Reproduction

```powershell
cd apps/desktop
bun run package:win          # or electron-builder with --config.electronDist=<clean electron dist>
.\dist\installers\h1bot-0.0.0-windows-x64.exe /S /D=D:\Temp\h1bot-accept
& "D:\Temp\h1bot-accept\H1BOT Dev.exe"
```

Then read the descriptor and probe the server:

```powershell
$d = Get-Content "$env:APPDATA\@h1bot\desktop-app\local-server.json" -Raw | ConvertFrom-Json
Invoke-WebRequest "$($d.url)/" -UseBasicParsing                                  # 200 text/html
Invoke-WebRequest "$($d.url)/api/health" -Headers @{ Authorization = "Bearer $($d.token)" } -UseBasicParsing
Invoke-WebRequest "$($d.url)/api/health" -UseBasicParsing                        # 401
```

Failure path: rename `<install>\resources\runtime` to `runtime.hidden`, relaunch,
confirm the error screen, then rename it back.

## Follow-up build: Windows title bar, product name and icons

A second build was produced after the first acceptance run to fix the Windows
window chrome, the visible product name and the icon pipeline. It supersedes the
artifact facts above for the current `dist` output; the journey evidence in
steps 1–3 was captured from the earlier build and is kept as history.

| Field | Value |
|---|---|
| Artifact | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | 170,342,899 bytes (162.4 MB) |
| SHA-256 | `B549EB630307D7BAF8116D60AA6D54824F08181FD39231E5A233F67909487DE5` |
| Executable | `H1bot.exe` (`ProductName` and `FileDescription` = `H1bot`, file version `0.0.0`) |
| Uninstaller | `Uninstall H1bot.exe` |
| Channel | `dev` (default), app id `ai.h1bot.desktop.dev` |
| Install directory | `D:\Temp\h1bot-accept2` |

Only what was actually run is listed below.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Silent install to a fresh directory: `h1bot-0.0.0-windows-x64.exe /S /D=D:\Temp\h1bot-accept2` | **PASS**, exit code `0` | install listing contains `H1bot.exe` |
| 2 | Desktop shortcut name and target | **PASS**: `H1bot.lnk` → `D:\Temp\h1bot-accept2\H1bot.exe` | shortcut inspection |
| 3 | Start menu shortcut name and target | **PASS**: `H1bot.lnk` → `D:\Temp\h1bot-accept2\H1bot.exe` | shortcut inspection |
| 4 | Window title | **PASS**: visible window and `MainWindowTitle` are `H1bot` | `evidence/step-04-caption-buttons.txt`, `evidence/step-04-windows-chrome.png` |
| 5 | Native Windows caption buttons, no fake mac dots | **PASS**: UI Automation found three `WinCaptionButton` elements at the top-right (`Minimise`, `Maximise`, `Close`, all `offscreen=False`); a 2 px pixel scan of the screenshot found 0 matches for `#ff5f57`, `#febc2e` and `#28c840` (the fake dots) | `evidence/step-04-caption-buttons.txt`, `evidence/step-04-windows-chrome.png` |
| 6 | Per-channel data folder | **PASS**: `%APPDATA%\ai.h1bot.desktop.dev` created with `local-server.json`, `h1bot.db`, `local-server.lock`; descriptor reported a live `url`, `port` and `pid` | descriptor read |
| 7 | Close path (Alt+F4 equivalent `WM_CLOSE`) | **PASS**: app exited in 227 ms; 2 s later 0 `H1bot` and 0 `h1bot-runtime` processes remained | process listing |
| 8 | Icon generator missing-source failure | **PASS**: `bun run icons` exited `1` with a loud message and wrote nothing because `assets/brand/app-icon.png` is absent; the checked-in `resources/icon.png` placeholder was left untouched and packaged | command output |
| 9 | Installer product name and Add/Remove entry | **PASS**: installer `VersionInfo.ProductName` is `H1bot`; the per-user uninstall entry is `H1bot 0.0.0` | `Get-Item ...VersionInfo`, uninstall registry |

### Icon generator smoke test

Because `assets/brand/app-icon.png` does not exist, no `.ico`, `.icns`, taskbar or
tray icon was shipped. The generator itself was exercised against the existing
brand logo into a scratch directory (`-Source ../../assets/brand/h1bot-logo-original.png
-OutDir build/icon-smoke`), then the scratch output was deleted:

- `icon.ico` is a valid ICO with 7 entries: 16, 24, 32, 48, 64, 128 and 256, with
  byte offsets matching each entry;
- `icon.icns` starts with `icns` and its declared length equals the actual file
  length (467,010 bytes);
- `icon.png`, `taskbar.png`, `tray.png` and `tray@2x.png` were written at 1024,
  256, 32 and 64 px.

The Windows title bar uses `titleBarStyle: 'hidden'` with a native overlay of
40 px, `#2E0A0E` background and `#FCFFFF` symbols, taken from
`dist/shell/theme.json` (generated from `@h1bot/design-tokens`). macOS and Linux
keep the frameless window and the macOS traffic lights; the injected CSS only
runs when the native overlay is active.

Checks run for this build: `bun x vitest run` in `apps/desktop` (20 files, 161
tests), and at the repository root `bun run lint`, `bun run typecheck`,
`bun run test` and `bun run build`, all exit code `0`.

## Evidence index

| File | Shows |
|---|---|
| `evidence/step-01-first-launch.png` | Installed app on first launch, real sign-in screen, `H1Bot` title |
| `evidence/step-02-runtime-missing.png` | Startup-error screen after the runtime directory is removed (no mock fallback) |
| `evidence/step-04-windows-chrome.png` | Follow-up build: `H1bot` window content below the 40 px maroon title-bar overlay strip |
| `evidence/step-04-caption-buttons.txt` | UI Automation output: window title and the three native `WinCaptionButton` controls, plus the fake-dot pixel scan |
