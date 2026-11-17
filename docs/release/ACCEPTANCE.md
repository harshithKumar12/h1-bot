# S10 installed-app acceptance

> **Latest result: [Run 8 — 2026-11-17](#run-8--2026-11-17), installed `main`
> `3b51853`: FAILED / BLOCKED, not release acceptance.** Post-#42 errors fail closed
> in seven classes and the hung-endpoint task also failed safely, though its row
> fails on the expected timeout reason; 429 recovery works, and checkpoint/pending
> approval passed. The
> actual UI memory export still fails, rejection leaves a failed task with an open
> approval, and browser-ON, voice, renderer-OFF, global memory OFF and credential
> preservation remain blocked or failed. Q8/D11/FB7/FB8/FB10 are unticked. Earlier
> reports remain historical evidence.

## Run 1 — 2026-11-10

Status: **FAILED**. The packaged app cannot obtain a control-plane session, so the
journey stops at pairing: the website links the computer, the app never notices,
entitlement stays `null`, and the workspace renders as "Plan ended". Details and
reproduction are below. Everything was run against a **packaged, installed**
build, not `bun run dev`.

## Build and CI

| Field | Value |
|---|---|
| Commit | `f3df00165f409c78f691e8788cb76db2143339bc` (fetched `origin/main` at run start) |
| Checkout | clean detached worktree `D:\Temp\opencode\s10-rc` |
| CI run | `release-desktop.yml` run `42767621785`, dispatched with `channel=dev` |
| CI result | **`windows` job FAILED** at "Build the NSIS installer"; `macos` cancelled; `publish` skipped — **no CI-produced `.exe` exists**, so its hash and signature cannot be reported |
| CI failure | `error: Could not resolve: "@h1bot/client"` at `packages/opencode-core/packages/sdk/src/index.ts:4:29`, then `[build-runtime] … failed (exit 1)`; identical to the local failure before the workaround below |
| Root cause | the root `workspaces` list omits `packages/opencode-core`, so its nested `workspace:*` dependencies are never linked by the root install |

Local workaround used to get an installer at all (not part of the CI command):
`bun install` inside `packages/opencode-core` (1293 packages), then
`bun run --cwd apps/desktop package:win`. The CI job does not run that install,
which is why it fails.

## Artifact actually installed

| Field | Value |
|---|---|
| Path | `D:\Temp\opencode\s10-rc\apps\desktop\dist\installers\h1bot-0.0.0-windows-x64.exe` |
| Size | 170,392,695 bytes |
| SHA-256 | `0E5058D1069D4262E3FAC2EF6BFA899834ED7BE85538B683D920D46D9FDAAABC` |
| Signature | **unsigned** — `Get-AuthenticodeSignature` → `Status NotSigned`, empty `SignerCertificate`; no signing certificate on this host |
| Product | H1bot, version `0.0.0`, channel `dev`, Electron 44.9.1 |
| Build-time URLs | `http://127.0.0.1:8787`, `http://127.0.0.1:5174` (confirmed in `dist/shell/build-config.json`) |
| Install | silent `/S` exit 0 → `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe`; Desktop and Start Menu shortcuts target that file |

This is **not** the CI artifact (CI produced none). It is the same
`package:win` command with the local URLs, after the out-of-band nested install.

## Environment (exactly as run)

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language 10.0.26300 (build 26300), x64 |
| Control plane | `apps/api` on `http://127.0.0.1:8787`, `H1BOT_PAYMENT_PROVIDER=fake`, migrations 001–003 applied |
| Database | PGlite over TCP `127.0.0.1:5433`, data dir `D:/Temp/opencode/pgdata-s10`, `@electric-sql/pglite-socket` with `maxConnections: 12` (the default of 1 resets concurrent requests) |
| Website | `apps/web` production build served at `http://127.0.0.1:5174`, `/api/*` proxied to `:8787`, built with `VITE_API_BASE_URL=/api` |
| Test account | `s10-accept-20261110121747@example.com` (trial, 2 bots, 2 computers) |
| Model | base URL `https://generativelanguage.googleapis.com/v1beta/openai`, model `gemini-2.5-flash`; key read from `GEMINI_API_KEY` in the test shell and typed into Settings (never printed, never written to a log or the DB) |

## Step results

Screenshots are in `docs/qa/screens/installed/`.

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Silent install, shortcuts, `H1bot` product name | **PASS** | `00-launch.png`; shortcut targets read `…\Programs\H1bot\H1bot.exe` |
| 2 | Launch, title exactly `H1bot` | **PASS** | window title `H1bot`; CDP target title `H1bot`; `00-launch.png` |
| 3 | Native Windows window buttons, one row only | **PASS** | `data-window-controls="native"`; `navigator.windowControlsOverlay.visible === true`, titlebar area `1145×40` (137 px reserved for caption buttons); `.window__buttons` absent; clicking the minimize hot spot minimised the window. `00-window-controls.png` is a screen capture — this display does not composite the OS overlay glyphs into BitBlt, so the buttons are verified through the API and the click, not pixels (see the note below) |
| 4 | No fake mac dots | **PASS** | only the empty `.window__chrome` drag strip remains; no `.traffic`/dot elements; `00-launch.png` |
| 5 | No sample data (`Ledger`, `ada@studio.dev`) | **PASS** | not present in the renderer bundle served by the runtime or in any screen; empty states only (`08-app-workspace.png`) |
| 6 | No model brand shown | **PASS** | screens show "OpenAI-compatible endpoint" and only the operator-typed `gemini-2.5-flash`; no vendor logo/name from the product |
| 7 | Web sign-up and sign-in | **PASS** | `POST /api/account/signup` 201, `POST /api/account/login` 200, account page 200; `01-web-signup.png`, `03-web-account.png` |
| 8 | Web mints a pairing code | **PASS** | `POST /devices/pairing-codes` 201; `02-web-pairing-code.png` |
| 9 | `h1bot://` opens/focuses the app and shows the code | **PASS** | `h1bot://pair?code=ECW7KFW36H` focused the app and rendered `Pair this computer / ECW7KFW36H`; `04-deeplink-pair.png` |
| 10 | Website authorizes the computer | **PASS** | `POST /api/device/pair` 200; "Computer authorized — S10 QA Windows"; `05-web-authorize.png`, `06-web-authorized.png` |
| 11 | App detects the completed pairing | **FAIL** | app stays on "Waiting for approval in your browser. This window updates by itself." indefinitely; `07-app-still-waiting.png`; `GET /api/pairing` → `{"paired":false,"controlPlaneConfigured":false}` |
| 12 | Entitlement loads in the app | **FAIL** | `GET /api/entitlement` → `entitlement:null`, `error.code=control_plane_unconfigured`; workspace shows "Plan ended · Free allowance" (`08-app-workspace.png`) |
| 13 | Create a bot | **FAIL** | rail "New bot" and "Create a bot" are locked with "Your plan ended…"; `POST /api/bots` → **403** `{"error":{"code":"control_plane_unconfigured","message":"This computer is not connected to an account yet."}}`; `09-app-new-bot.png` |
| 14 | Configure the model from the environment | **PASS** | Base URL + model saved; key saved through Settings → Windows Credential Manager target `h1bot/secrets/model.openai-compatible.apiKey`; key appears 0 times in app data/resources and the input is cleared; `11-app-key-saved.png` |
| 14b | Model settings survive a relaunch | **FAIL** | base URL/model live in `localStorage` (`h1bot.model.endpoint`) on the runtime's random-port origin (`http://127.0.0.1:<port>/`); after relaunch the origin changes and both read back empty, while the key stays in Credential Manager. Probe after relaunch: `localStorage.getItem('h1bot.model.endpoint')` → `null` |
| 15 | Task that needs approval → approve | **BLOCKED** | needs a bot; step 13 fails |
| 16 | Kill via Task Manager mid-task → relaunch → resume → finish | **BLOCKED** | needs a task; step 15 fails |
| 17 | `Ctrl+J` opens the four-tab work panel | **PASS** | panel opens with `Automation`, `Browser`, `Review`, `Terminal`; second `Ctrl+J` closes it; `13-app-work-panel.png`, `17-app-panel-closed.png` |
| 18 | Review checkpoint diff / revert, Files tree, Terminal commands | **BLOCKED** | every tab shows "No bot selected"; these views are per-bot and need a task; `14-app-review-tab.png`, `15-app-terminal-tab.png` |
| 19 | Expired / read-only plan states | **BLOCKED** | no control plane session, so a real expired plan cannot be produced; the null-entitlement fallback ("Plan ended") is not the same state |
| 20 | Stop the runtime → blocking error screen, no mock data | **PASS** | with `resources/runtime` renamed and the app restarted, the shell loads `startup-error.html`: "The local server did not start … the app never falls back to sample data", with Try again / Save diagnostics; `18-runtime-stopped.png` |

`GET /api/bootstrap` on the real runtime: 200 with `accountId:null` and
`plan.error.code=control_plane_unconfigured`; `POST /api/pairing-code` → 409.
K6 (real runtime, never mock data) holds. **Q8 is not ticked.**

Screenshot note: in-app screens are CDP `Page.captureScreenshot` (page content,
no OS chrome). `00-window-controls.png` is a `CopyFromScreen` capture of the
window rect; on this host the composited caption glyphs are not present in a
BitBlt, so the single control row is evidenced by the DOM attribute,
`navigator.windowControlsOverlay` and the working minimize hot spot rather than
by pixels in that file.

## Failure and reproduction

**The packaged app has no way to obtain or keep a control-plane session.**
The runtime child process is started with a fixed env allowlist that excludes
`H1BOT_CONTROL_PLANE_TOKEN` (`apps/desktop/src/shell/runtime-server.ts`,
`ENV_ALLOWLIST`), and no shell or renderer code writes that token. The runtime
therefore builds `controlPlane: null`, so `/api/pairing-code` returns 409, the
app never polls the pairing status it just had approved, and the entitlement
cache can never be filled.

Reproduce:

1. Start `apps/api` against Postgres/PGlite and serve `apps/web`; build the
   installer with `H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:8787` and
   `H1BOT_WEBSITE_URL=http://127.0.0.1:5174`; install it.
2. Sign up on the website, open `#/device`, and mint a code.
3. Run `h1bot://pair?code=<CODE>`; the app shows the code and waits.
4. On the website open `#/device/<CODE>`, name the computer, and click
   **Authorize this computer** → 200, device appears on the account page.
5. The app still says it is waiting; `GET /api/pairing` is `paired:false`,
   `controlPlaneConfigured:false`; entitlement is `null`, so the workspace says
   "Plan ended" and bot creation is locked.

Also fixed during this run (user-reported, outside the "no feature-code fixes"
rule): the renderer drew a second row of window buttons under the native ones
because `readNativeWindowControls` compared the preload's object
(`{overlay,inset,height}`) to `true`. `apps/desktop/src/renderer/shell/native-window.ts`
now accepts the object form; the rebuilt installer above is the fixed one.

## Gate

- K6: **verified** (real local runtime, no mock data, blocking error when it fails).
- Q8 (packaged six-step journey against a live control plane): **FAILED**, unticked.
  Steps 11–16 and 18–19 are the blockers; steps 1–10, 14, 17 and 20 pass.

---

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

---

## Run 2 — 2026-11-11 (installed build, control plane on localhost)

Status: **FAILED**. The installed app pairs, loads the trial plan and keeps task
history, but the six-step journey stops at "run a task": Settings never gives the
endpoint/model to the local runtime, so every task fails `missing_api_key` for
provider `deepseek`. A normal quit and relaunch also drops back to the intake
screen even though the device credential and the cached plan both survive.

Everything below was run against a **packaged, installed** build (never
`bun run dev`). Screenshots are in `docs/qa/screens/installed-2/`.

### Artifacts

| Field | CI artifact | Installed for the journey |
|---|---|---|
| Commit | `bcf8675` (`origin/main` at run start) | same `bcf8675` |
| CI run | `release-desktop.yml` [42950384159](https://github.com/harshithKumar12/h1-bot/actions/runs/42950384159), `channel=dev` (windows, macos, publish all success) | - |
| File | `h1bot-windows` artifact → `h1bot-0.0.0-windows-x64.exe` | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| SHA-256 | `638CE4D792DCD374AF0C71BDE10CECA36AA238DBB6FAD5FD643B7A06004984C7` — recomputed and equal to the published `.sha256` | `13AE4EA8E8BC53AD901D619FC318FFBDEDE80AD65D88FF7D546852D37A24FBEB` |
| Signature | `NotSigned` (no signer certificate on this host) | `NotSigned` |
| Baked URLs | **production** — `https://api.h1bot.app`, `https://h1bot.app` (`dist/shell/build-config.json` inside the asar) | `http://127.0.0.1:8787`, `http://127.0.0.1:5174` (`H1BOT_CHANNEL=dev`) |
| Install | silent `/S`, exit 0 | silent `/S`, exit 0 (over the CI install) |

**Why two artifacts.** The CI installer is the release artifact and its hash
verifies, but it is wired to the production control plane, so it cannot exercise
a localhost `apps/api`/`apps/web` pair. It was installed once to confirm install
and launch; the journey itself used the local-URL
build produced from the same commit with
`H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:8787`,
`H1BOT_WEBSITE_URL=http://127.0.0.1:5174`, `H1BOT_CHANNEL=dev`. The installed
app's `GET /api/bootstrap` links (`website`, `account`, `pairing`) point at
`http://127.0.0.1:5174`, which confirms which build is running.

### Environment (exactly as run)

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language 10.0.26300, x64 |
| Control plane | `apps/api` on `http://127.0.0.1:8787`, `H1BOT_PAYMENT_PROVIDER=fake`, migrations 001–003 applied |
| Database | PGlite over TCP `127.0.0.1:5433`, data dir `D:/Temp/opencode/pgdata-s10-2` |
| Website | `apps/web` production build served at `http://127.0.0.1:5174`, `/api/*` proxied to `:8787`, built with `VITE_API_BASE_URL=/api` |
| Test account | `s10-2-web2-183639@example.test` — trial, ends 21 Nov 2026, 2 bots / 2 computers |
| Model | `http://localhost:20128/v1`, model `claude-fable-5.1`, key read from `.env` (never printed, never written to a log or the DB) |

The web build must be produced with `VITE_API_BASE_URL=/api`. Without it the site
silently runs `createMockApi()` (`apps/web/src/api/index.ts`), which mints
`XXXX-XXXX` codes that the app can never redeem. The `installed-2` web screens
were re-taken after rebuilding with `/api`.

### Step results

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Recompute the CI artifact hash before installing | **PASS** | `638C…84C7` equals the published `.sha256`; `NotSigned` |
| 2 | Install and launch | **PASS** | silent `/S` exit 0; `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe`; title `H1bot`; `00-app-launch.png` |
| 3 | Web sign-up, then sign-in | **PASS** | `01-web-signup.png`, `02-web-account.png`, `04-web-signin.png`, `05-web-signed-in.png` |
| 4 | Web mints a pairing code on `#/device` | **PASS** | `POST /devices/pairing-codes` 201, 10-character code; `06-web-device.png`, `03-web-pairing-code.png` |
| 5 | `h1bot://pair?code=…` focuses the app and shows the code | **PASS** | `13-app-code-entry.png`, `29-app-after-approve.png` |
| 6 | App redeems the code; the runtime pairs | **PASS** | `/api/pairing/status` → `{"state":"paired","paired":true,"accountId":"34bd6297-…"}` — only after the stale computer was removed (F1) |
| 7 | Plan and account load in the app | **FAIL** | runtime `/api/bootstrap` → `plan:"trial"`, `online:true`, email set; the UI still shows "Free", an empty "Signed in as" and "Reconnect to continue" until the hand-off is repeated (F3). `20-app-paired-web-account.png`, `29-app-after-approve.png` |
| 8 | Create a bot | **PASS** | `25-app-bot-created.png`; bot id persisted in `bot-workspaces.json` |
| 9 | Configure endpoint / model / key in Settings | **FAIL** | toast "Endpoint saved", but `GET /api/settings` → `{"endpoint":null,"model":null,"permissionLevel":null}` (F4). `24-app-settings-model.png` |
| 10 | Run a task that asks for approval, then approve | **BLOCKED** | task dies before step 1: "Stopped (fatal · missing_api_key): No API key stored for provider deepseek" (F4). `26-app-task-failed.png` |
| 11 | Kill mid-task, relaunch, resume | **BLOCKED** in the app / **PASS** at runtime level | no task can start. `bun run smoke:real` (dev-only `.env` path, same endpoint) → `RESULT: PASS` in 50.7 s: reclaimed, resumable, resumed step, done, report.md, logs clean |
| 12 | Quit and relaunch keeps the session | **FAIL** | normal window close + relaunch lands on the intake screen, while `cmdkey` still holds `h1bot/secrets/device.token`, `entitlement-cache.json` holds the trial plan, `/api/pairing/status` is `paired:true` and `/api/bootstrap` still has the bot and the failed task (F2). `28-app-relaunch.png`, `29-app-after-approve.png` |
| 13 | "Enter a code" fallback | **FAIL** | the screen calls `POST /api/pairing-code`, which is 409 for a device without a session, and reports "Could not reach the pairing service" (F5). `21-app-intake-unpaired.png`, `13-app-code-entry.png` |
| 14 | Revoked computer | **PASS** | `control_plane_unauthorized`, "This computer is no longer authorized.", credential dropped, new tasks blocked; `17-app-revoked.png` |
| 15 | Control plane unreachable | **PASS** | `control_plane_unreachable`, cached plan kept, no "Plan ended" banner; `16-app-control-plane-down.png` |
| 16 | Free plan bot allowance | **PASS** | bot #3 refused with 403 `bot_read_only`, "Your plan allows 2 bots…"; `15-app-free-plan.png` |
| 17 | Remove the stale computer and pair again | **PASS** | `22-web-computers-before-remove.png`, `23-web-computers-after-remove.png`, `27-web-account-computer-paired.png` |

Steps 14–16 were measured earlier in this same run against the same installed
build, with the first test account (`s10-2-app-180701@example.test`); they are
listed here because they are part of the accepted scope.

### Failures and reproduction

**F1 — re-pairing after the device credential is lost fails with `device_exists`.**
1. Pair the computer with account A (succeeds).
2. Lose or delete the credential (`cmdkey /delete` of `h1bot/secrets/device.token`,
   or a reinstall that starts from an empty data dir).
3. Mint a new code in the browser for account A and open `h1bot://pair?code=…`.
4. `POST /api/pairing/redeem` → **409** `{"error":{"code":"device_exists","message":"The account service refused that request."}}`;
   the runtime stays `unpaired` and the code stays unused.
5. The app reports "Could not reach the pairing service", which is the wrong cause.

Removing the computer on the web account page (`Remove`, screenshots 22/23) and
minting a fresh code makes the same flow succeed. A reinstall starts from the
same state (no credential, device row still registered), so it is expected to hit
the same 409; that path was not run end-to-end here.

**F2 — relaunch does not restore the paired session (UI only).**
1. Pair, create a bot, run a task.
2. Close the window normally; relaunch `H1bot.exe`.
3. The app shows the intake screen (`Your agents. Your keys. Your machine.` /
   `Continue in browser` / `Enter a code`) — screenshot `28-app-relaunch.png`.
4. At the same time: `cmdkey /list` still has `h1bot/secrets/device.token`,
   `%APPDATA%\ai.h1bot.desktop.dev\entitlement-cache.json` holds the trial plan,
   `/api/pairing/status` → `paired:true` and `/api/bootstrap` returns the same bot
   and task. `credentialExpiresAt` reads `null` after the relaunch where it was a
   timestamp before, so the expiry is not restored from the store.
5. Repeating the browser hand-off and pressing "I approved it" opens the
   workspace with the account, "Trial ends 21 Nov" and the old history
   (`29-app-after-approve.png`).

**F3 — the renderer keeps the boot-time snapshot after pairing.**
Pair a freshly launched, unpaired app through the deep link and then look at the
workspace without restarting: the profile shows `?` / `Free` and the thread shows
"Reconnect to continue. New tasks are paused until H1bot can check your account.",
while `/api/bootstrap` reports `plan:"trial"`, `online:true` and the account
email. `apps/desktop/src/bridge/live.ts` (`createLiveDesktop`) copies
`snapshot.entitlement` and `snapshot.account` into `deps` once at boot, and
nothing re-fetches them after pairing (observed).

**F4 — Settings never configures the model the runtime uses (journey blocker).**
1. Open Settings, type Base URL `http://localhost:20128/v1`, Model name
   `claude-fable-5.1`, and a key; click "Save endpoint".
2. The UI shows "Endpoint saved" (`24-app-settings-model.png`); `GET
   /api/settings` still returns `{"endpoint":null,"model":null,"permissionLevel":null}`.
3. The New bot dialog says "No model configured".
4. Send any task: "Stopped (fatal · missing_api_key): No API key stored for
   provider deepseek" (`26-app-task-failed.png`).

Cause: `SettingsDialog.saveEndpoint` calls `writeModelConfig(...)`, which writes
to `localStorage` only; the runtime's `PATCH /api/settings` is never called.
Bots are created with `DEFAULT_MODEL {provider:'deepseek', model:'deepseek-v4.1-flash'}`
(`packages/runtime-server/src/server.ts`), and the packaged
`DEFAULT_PROVIDER_SPECS` in `packages/harness-adapter/src/provider/registry.ts`
contains only `DEEPSEEK_PROVIDER` (`api.deepseek.com`). The key saved through the
secrets port is `model.openai-compatible.apiKey`, which that provider never reads.

The same endpoint and key complete `bun run smoke:real` (dev-only `.env` path)
in 50.7 s with approve → SIGKILL → resume → done, so the endpoint works and the
defect is in the desktop settings wiring plus the packaged provider registry, not
in the model gateway. Earlier probes of that gateway during setup returned
`502` wrapping upstream `402 "Daily check-in required to use free models"`; by the
time the smoke ran it served the model normally.

**F5 — "Enter a code" cannot accept a typed code.**
1. Launch an unpaired app and click "Enter a code" on the intake screen.
2. The screen shows `•••-•••` and "Could not reach the pairing service"
   (`21-app-intake-unpaired.png`).
3. It calls `POST /api/pairing-code`, which the runtime answers 409 by design
   (the website mints codes); there is no input field, so the advertised fallback
   cannot be used and the message names the wrong cause.

### Runtime-level model proof

`bun run smoke:real` with `H1BOT_DEV_ENV=1` and the provided `.env`
(`http://localhost:20128/v1`, `claude-fable-5.1`) on the same commit:

```text
$ bun run scripts/smoke/real.ts
PASS reclaimed
PASS resumable
PASS resumed step
PASS done
PASS report.md
PASS logs clean
elapsed: 50.7s
RESULT: PASS
```

This is the dev-only path: it wires the endpoint through `.env` and
`providerFromDevEnv`, which a packaged build refuses. It proves the runtime can
approve, survive a SIGKILL and resume with this endpoint; the installed app fails
earlier, in its own settings wiring (F4).

### Gate

| Gate | State | Why |
|---|---|---|
| Q8 packaged six-step journey against a live control plane | **not ticked** | steps 7, 9, 10, 12, 13 fail or are blocked |
| D11 sign-in and device authorization screens | **not ticked** | the installed app needs a repeated browser hand-off, drops to intake on relaunch, and the "Enter a code" screen is dead |

Both stay unticked. Run 1's gate section above is unchanged.

## Run 3 — 2026-11-12 (installed build, S10's seven failures re-checked)

Status: **PASS on items 1-6 and their installed evidence; item 7's real-task step
is blocked by a known bug that already exists on `main` (not introduced here).**
The seven run-2 failures were fixed on branch `l9-model-settings-pairing`
(base `origin/main` `52976b5`). The installed journey below re-tests each one on a
packaged, installed build, never `bun run dev`. Screenshots are in
`docs/qa/screens/installed-3/`.

The one step this run cannot finish is *"run a real task end to end"*. The task
starts (the Settings model reaches the runtime, the composer unlocks and the
server accepts it), then fails with `sandbox_unavailable` / "The sandbox folder
could not be created." That is the known L10 defect on `main`: the sandbox root
folder is never created, so a real task can fail before approval. It is
deliberately **not** fixed here (see the PR description for the steps that must
be re-run after L10 merges). It is not a model-settings failure.

### Artifacts

| Field | Value |
|---|---|
| Branch | `l9-model-settings-pairing`, based on `origin/main` `52976b5` |
| Installer | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | `170,578,083` bytes |
| SHA-256 | `64B58C514166B95FA7ABEB548993083C96D52817C13D65C4E6168C1F92B6C25A` |
| Signature | `NotSigned` (no signer certificate on this host) |
| Baked URLs | `http://127.0.0.1:8787` (control plane), `http://127.0.0.1:5174` (site) — `apps/desktop/dist/shell/build-config.json` |
| Install | silent `/S`, exit 0 into `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe` |
| Icon | `assets/brand/app-icon.png` replaced with the supplied artwork (1254→1024 LANCZOS, RGBA, no crop), then `bun run icons` regenerated `.ico`, `.icns`, tray and taskbar PNGs |

The packaged build was produced from this branch with
`H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:8787`, `H1BOT_WEBSITE_URL=http://127.0.0.1:5174`
and `H1BOT_CHANNEL=dev`. `electron-builder`'s Electron download fails with
`read ECONNRESET` on this host, so the cached `electron-v44.9.1-win32-x64.zip`
was extracted and passed with `-c.electronDist=...`; the app it packages is the
branch build, unchanged.

### Environment (exactly as run)

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language 10.0.26300, x64 |
| Control plane | `apps/api` on `http://127.0.0.1:8787`, `H1BOT_PAYMENT_PROVIDER=fake`, migrations 001-003 applied |
| Database | PGlite over TCP `127.0.0.1:5433`, data dir `D:/Temp/opencode/pgdata-s10-3` |
| Website | `apps/web` production build served at `http://127.0.0.1:5174`, `/api/*` proxied to `:8787`, built with `VITE_API_BASE_URL=/api` |
| Test account | `s10-3-web-170323@example.test` — trial, ends 22 Nov 2026, 2 bots / 2 computers |
| Model | Base URL `http://localhost:20128/v1`, model name `claude-fable-5.1`; the key was typed from `.env`, never printed, never written to a log or the database |
| App data | `%APPDATA%\ai.h1bot.desktop.dev` removed before the run; `h1bot/secrets/*` entries deleted |

One environment trap worth recording: a root `bun run build` rebuilds `apps/web`
**without** `VITE_API_BASE_URL`, which silently switches the site to
`createMockApi()` and makes every real account look invalid. The web bundle was
rebuilt with `VITE_API_BASE_URL=/api` before the journey and every page below was
captured from that build.

### Item results

| # | S10 item | Result | Evidence |
|---|---|---|---|
| 1 | Settings endpoint + model name in runtime SQLite, API key in the OS credential store, test connection, survives relaunch | **PASS** | `15-settings-empty.png`, `16-settings-saved.png`, `17-settings-test-connection.png` ("Connected. The endpoint answered for this model."), `18-app-model-ready.png`, `20-settings-persisted.png` after a full relaunch (`http://localhost:20128/v1`, `claude-fable-5.1`, "A key is saved") |
| 2 | One generic OpenAI-compatible provider from saved settings; no model yet = "Set up a model", task does not start, no fatal error | **PASS** | `12-app-bot-dialog-empty.png` (Model row reads "Set up a model"), `13-app-bot-dialog-filled.png`, `14-app-bot-no-model.png` (thread: "Set up a model" + "Open settings"; Send and composer disabled), `18-app-model-ready.png` (same bot runs once Settings is saved) |
| 3 | Relaunch opens the workspace when a valid credential exists; pairing screen only without one | **PASS** | `19-relaunch-workspace.png` (workspace directly after relaunch, no intake), `24-app-unpaired-relaunch.png` (after deleting only `h1bot/secrets/device.token`: intake + "Enter a code"), `30-relaunch-offline-cached.png` (control plane stopped: workspace still opens from the cached entitlement, banner "You're offline. H1bot works until 13 Nov, 23:16, then needs to reconnect.") |
| 4 | Typed code is redeemed by the app; clear messages for wrong/expired/reused codes | **PASS** | `04-app-code-entry.png`, `05-app-code-typed.png`, `10-web-pairing-code.png` (site mints, never redeems), `11-app-paired.png` (app redeemed it and linked the computer), `09-app-code-invalid.png` (wrong code: "This pairing code is not valid. Start pairing again."), `25-app-code-used.png` (replayed used code: same sentence), `27-app-code-expired.png` (code minted with `H1BOT_PAIRING_CODE_TTL_SECONDS=3` and typed 6 s later: same sentence) |
| 5 | Re-pairing the same installation replaces the old device record and rotates the credential instead of `409 device_exists`; Remove button and per-plan limit kept | **PASS** | `10-web-pairing-code.png` + `11-app-paired.png` (first re-pair on this installation), `23-web-account-computers.png` (exactly one `LAPTOP-BPHDFPIV`, `windows`, with the **Remove** button), `29-app-paired-final.png` (second re-pair after the credential was deleted: workspace opens, no 409) |
| 6 | New app icon, regenerated `.ico`/`.icns`/tray icons, before and after shown | **PASS** | `icon-before.png` (1254x1254 source), `icon-after.png` (1024x1024 RGBA, no crop), `icon-before-after.png`; `apps/desktop/resources/{icon.png,icon.ico,icon.icns,taskbar.png,tray.png,tray@2x.png}` regenerated by `bun run icons`; the new icon is visible in `00-app-launch.png`, `08-intake.png` and every app screenshot |
| 7 | Tests for each item; lint, typecheck, test, build; installer, install, verify items 1-5 on the real app; screenshots; PASS/FAIL; PR without merge | **PASS except the real-task step, blocked by L10** | `bun run lint`, `bun run typecheck`, `bun run test` (1600 pass / 0 fail across 12 packages; desktop 33 files / 262 tests) and `bun run build` all exit 0. `21-task-draft.png` shows the unlocked composer with the Settings model; `22-task-attempt.png` shows the task accepted and then failed `sandbox_unavailable` — the L10 bug on `main`, not a settings failure. `smoke:real` and the approval/kill/resume steps are blocked for the same reason and could not be completed in this run. |

### Failure that is *not* fixed here (L10)

`GET /api/tasks` on the installed app's local server returns:

```json
{"state":"failed","model":{"provider":"openai-compatible","model":"claude-fable-5.1"},
 "lastError":{"kind":"fatal","code":"sandbox_unavailable","message":"The sandbox folder could not be created."}}
```

This is the pre-existing `main` defect described in the L10 note: the sandbox
root folder is never created, so a real task fails before approval. Per the task
split it must not be fixed in this branch. Verification steps that therefore
**could not be completed** and must be re-run after L10 merges:

1. the installed app running a task to completion (approval -> kill -> resume),
2. `bun run smoke:real` against the installed build.

Everything else in items 1-5 is proven with the screenshots above.

### Gate

| Gate | State | Why |
|---|---|---|
| Q8 packaged six-step journey against a live control plane | **still not ticked** | the journey reaches the task step, but the run stops at `sandbox_unavailable` (L10); items 1-6 are proven, the end-to-end task is not |
| D11 sign-in and device authorization screens | **PASS** | installed app pairs from a typed code, re-pairs on the same installation, relaunches straight into the workspace, and shows a clear refusal for wrong/used/expired codes |

## Run 4 — 2026-11-13 (installed build, full journey plus the extra checks)

Status: **the six-step journey passes end to end on the installed build**, including a
task that asks for approval, is killed mid-step, is relaunched and finishes with a
single execution. **Two defects remain** and keep the gate closed: stopping the local
runtime leaves the window on stale data with no blocking error (D1), and an approval
that was pending when the app was killed stays "Approval needed" after the relaunch,
resume and approval (D2). The remaining extra checks pass.

Everything below was run against a **packaged, installed** build (never `bun run dev`).
Screenshots are in `docs/qa/screens/installed-3/`.

### Artifacts

| Field | CI artifact | Installed for the journey |
|---|---|---|
| Commit | `d09982a2e3f67a929a934dbbc98dab0bc2730ea4` (`origin/main` at run start) | same `d09982a` |
| CI run | `release-desktop.yml` run `43469531135`, `channel=dev` (`windows`, `macos`, `publish` all success) | - |
| File | `h1bot-windows` artifact → `h1bot-0.0.0-windows-x64.exe` | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | `169,081,756` bytes | `170,495,731` bytes |
| SHA-256 | `1CCF1EF6BD22676A400EEF45AD3ECE909C3BC1FFC340E4BC6213037C6D056760` — recomputed and equal to the published `SHA256SUMS` / `manifest.json` | `1805D16B5FC5B4CCD0EAC97F89D32705DA3B5BE2F6FC732671EBC34848AEFD6E` |
| Signature | `NotSigned` (no signer certificate on this host) | `NotSigned` |
| Baked URLs | **production** — `https://api.h1bot.app`, `https://h1bot.app` (`apps/desktop/dist/shell/build-config.json` inside the asar) | `http://127.0.0.1:8787`, `http://127.0.0.1:5174` (`H1BOT_CHANNEL=dev`) |
| Install | silent `/S`, exit 0; launched once (`00-ci-installer-launch.png`) | silent `/S`, exit 0 (over the CI install) |

**Why two artifacts.** The CI installer is the release artifact and its hash verifies,
but it is wired to the production control plane, so it cannot exercise a localhost
`apps/api`/`apps/web` pair. It was installed once to confirm install and launch; the
journey itself used the local-URL build produced from the same commit with
`H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:8787`,
`H1BOT_WEBSITE_URL=http://127.0.0.1:5174`, `H1BOT_CHANNEL=dev`. The installed app's
`GET /api/bootstrap` links (`website`, `account`, `pairing`) point at
`http://127.0.0.1:5174`, which confirms which build is running.

The local build needed `-c.electronDist=D:\Temp\opencode\electron-dist` because
`electron-builder`'s Electron download fails with `read ECONNRESET` on this host; the
app it packages is the same commit's build.

### Environment (exactly as run)

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language 10.0.26300, x64 |
| Control plane | `apps/api` on `http://127.0.0.1:8787`, `H1BOT_PAYMENT_PROVIDER=fake`, migrations 001–003 applied |
| Database | PGlite over TCP `127.0.0.1:5433`, data dir `D:/Temp/opencode/pgdata-s10-3` |
| Website | `apps/web` production build served at `http://127.0.0.1:5174`, `/api/*` proxied to `:8787`, built with `VITE_API_BASE_URL=/api` |
| Test account | `s10-3-web-230719@example.test` — trial, ends 23 Nov 2026, 2 bots / 2 computers |
| Model | Base URL `http://localhost:20128/v1`, model `claude-fable-5.1`; the key was typed from `.env`, never printed and never written to a log, the database or the diagnostics export |
| App data | `%APPDATA%\ai.h1bot.desktop.dev` removed before the journey; `h1bot/secrets/*` entries deleted; a leftover OS credential from an earlier run would otherwise start the app paired |

### Step results

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Recompute the CI artifact hash before installing | **PASS** | `1CCF…6760` equals the published `SHA256SUMS` / `manifest.json`; `NotSigned`; production URLs |
| 2 | Install and launch | **PASS** | silent `/S` exit 0; `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe`; `00-ci-installer-launch.png`, `01-app-first-launch.png` |
| 3 | Web sign-up, then sign-in | **PASS** | `01-web-signup.png`, `02-web-account.png` |
| 4 | Web mints a pairing code on `#/device` | **PASS** | 10-character code, page never redeems it; `03-web-pairing-code.png` |
| 5 | `h1bot://pair?code=…` pairs the app and loads the entitlement | **PASS** | `04-app-paired.png` (runtime `paired`), `04b-app-after-pair-wait.png`, `05-app-workspace-paired.png` (account, trial, one computer). Observed: the window stays on "Waiting for approval" until "I approved it" is clicked even though the runtime has already redeemed the code |
| 6 | Create a bot | **PASS** | `07-app-bot-dialog.png`, `07b-app-bot-dialog-filled.png` |
| 7 | Bot with no model shows "Set up a model" | **PASS** | `08-app-bot-no-model.png` (thread "Set up a model" + "Open settings", composer blocked) |
| 8 | Settings endpoint + model + key; test connection | **PASS** | `09-settings-empty.png`, `10-settings-saved.png`, `11-settings-test-connection.png` ("Connected. The endpoint answered for this model."), key typed and never printed |
| 9 | Settings reach the runtime; the bot runs | **PASS** | `12-app-model-ready.png` |
| 10 | Settings survive a relaunch; relaunch opens the workspace; `GET /api/settings` has no key | **PASS** | `13-relaunch-workspace.png` (no intake, no pairing screen), `14-settings-persisted.png`; `GET /api/settings` → `{"endpoint":null,"modelEndpoint":"http://localhost:20128/v1","model":{"provider":"openai-compatible","model":"claude-fable-5.1"},"permissionLevel":null,"hasKey":true}` — no key value in the response |
| 11 | Task asks for approval → approve → kill mid-task → relaunch → resume → finish | **PASS** | `15-task-draft.png`, `17-relaunch-midtask.png`, `18-task-approved-resumed.png`, `19-task-done.png`; after relaunch `/api/bootstrap` recovery = `reclaimed:[task_a84…], resumable:[task_a84…]`, the task re-asked approval and completed both steps; `slow-once.txt` 1 byte, `report.md` 18 bytes |
| 12 | Tier-2 approval answered after relaunch; the task continues with no double execution | **PASS on the function, FAIL on the UI state (D2)** | `20-tier2-after-relaunch.png` (waiting approval), `21-tier2-ask.png`, `21-tier2-approved-after-relaunch.png`, `21-tier2-done-after-reload.png`; `/api/tasks/task_b1cb…` `state:"done"`, approval `approved`; `tier2-relaunch.txt` exactly 1 byte; the stale pre-kill approval card never settles and the bot keeps "Needs approval / 1 approval needed" (D2) |
| 13 | Revoked device loses access | **PASS** | `34-web-computers-before-revoke.png` (1 of 2 authorized), `35-web-computers-after-revoke.png` (0 of 2), `36-app-revoked.png` (intake, workspace gone); `GET /api/pairing/status` → `{"state":"revoked","paired":false,"error":{"code":"device_revoked","message":"This computer is no longer authorized. Pair it again."}}`; `h1bot/secrets/device.token` gone from the OS credential store |
| 14 | Typed "Enter a code" pairs the app | **PASS** | `30-app-code-entry.png` (input + "Pair this computer"), `31-app-code-typed.png`, `32-app-paired-typed.png` (workspace, account, trial, history); repeated after the revocation in `38-app-code-typed-final.png`, `39-app-paired-final.png` |
| 15 | Re-pairing the same installation replaces the device record instead of `409 device_exists` | **PASS** | delete only `h1bot/secrets/device.token`, relaunch, pair from a typed code: `33-web-computers-after-repair.png` shows `1 of 2 authorized`, one `LAPTOP-BPHDFPIV` row, no duplicate and no 409 |
| 16 | Unreachable control plane shows an offline state, not "Plan ended" | **PASS** | control plane stopped, app relaunched: `24-control-plane-down.png` — banner "You're offline. H1bot works until 14 Nov, 23:35, then needs to reconnect.", plan line still "Trial ends 23 Nov, 23:07", no "Plan ended" anywhere. The build says "You're offline." rather than "Not connected" |
| 17 | Expired plan shows read-only bots | **PASS** | fixture: plan set to `monthly` and 4 bots created, then `status='expired'`; after reload the plan line reads "Plan ended · Free allowance", the banner "Your plan ended. H1Bot falls back to Free and keeps every history readable. Only the earliest 2 bots can start new tasks; later bots are read-only…", the sidebar marks "Read-only" and the bot thread shows "This bot is read-only on your current plan" + "Upgrade": `25-expired-plan-readonly.png`, `26-expired-plan-readonly-bot.png`, `27-expired-plan-readonly-bot.png` |
| 18 | Stopping the local runtime shows a blocking error, not mock data | **FAIL (D1)** | `22-runtime-stopped.png`, `23-runtime-stopped-30s.png` — the shell restarts the runtime (new pid, new loopback port) but the window keeps the last snapshot; no error, no banner, and the renderer's loopback calls fail (`fetch failed`) until the app is restarted |
| 19 | Approval signing key not recoverable from app data, exports or logs | **PASS** | the key exists only as the OS credential `h1bot/secrets/approval.signingKey` (182 chars). Scanned every readable file under `%APPDATA%\ai.h1bot.desktop.dev` (including `h1bot.db`, `entitlement-cache.json`, `local-server.json`, `bot-workspaces.json`), the `GET /api/diagnostics/export` bundle, `api-3.log` and the site log: 107 files, 0 matches for the key (raw and base64url-normalised). The export lists only `secretNames:["device.token","model.openai-compatible.apiKey"]` — not the signing key, and no values |

Tier-2 here is the `executes_code` approval (`node -e "…appendFileSync…"`), not a
messaging tool: the trial entitlement carries `integrations:false`, so the Gmail
`send_message` path is unavailable. It is the same "step needs your decision before it
runs" gate and the same `Approval` record handled after the relaunch.

### Failures and reproduction

**D1 — stopping the runtime leaves the workspace on stale data, with no blocking error.**
1. Pair the installed app, run tasks until the workspace has history.
2. Kill only the runtime child (`h1bot-runtime.exe`, parent `H1bot.exe`); leave the window open.
3. The shell restarts the runtime within seconds (a new `h1bot-runtime.exe` and a new loopback port), but the window still shows the previous task and bot state — `22-runtime-stopped.png`, `23-runtime-stopped-30s.png`.
4. `globalThis.__H1BOT_LOCAL_SERVER__` in the renderer still points at the dead port, so every local call fails (`fetch failed`) and nothing refreshes. There is no error screen and no "runtime stopped" banner; per `apps/desktop/src/shell/preload.cjs` the target is read once with `sendSync`, and the `IPC.localServer` message the shell sends after a restart (`onRestart`) has no renderer listener.
5. A full app restart is the only recovery. If the injected target were missing entirely, `readInjectedServer` falls back to the mock workspace, which is the failure mode this check exists to catch.

**D2 — an approval that was pending when the app was killed never settles in the UI.**
1. Start a task whose first step needs approval and wait for the "Approval needed" card (do not answer it).
2. Kill the app (`taskkill /T /F`), relaunch it. Recovery parks the task as `waiting_approval`.
3. Resume the task (`POST /api/tasks/:id/resume`); a fresh approval request is created and `GET /api/tasks/:id` reports it, then approve it in the UI.
4. The task runs once and reaches `state:"done"` (`tier2-relaunch.txt` exactly 1 byte), and the new approval card shows "Approved at 23:31".
5. The **old** card from step 1 stays as "Approval needed" (23:30) and the bot chip stays "Needs approval / 1 approval needed" even though the task is Done — before and after `location.reload()`, and after a full relaunch. The pre-kill card is persisted as an unresolved thread item and nothing settles it when the approval is answered or the step completes.

Observed but not counted as failures:

- The deep link pairs the runtime immediately, but the window keeps "Waiting for approval" until "I approved it" is clicked (`04-app-paired.png` vs `05-app-workspace-paired.png`).
- The revoked app drops to the plain intake screen (`36-app-revoked.png`); the reason ("This computer is no longer authorized. Pair it again.") is only in `GET /api/pairing/status`, not on the screen.

### Gate

| Gate | State | Why |
|---|---|---|
| Q8 packaged six-step journey against a live control plane | **still not ticked** | the journey itself now passes (sign-up → code → deep-link pairing → bot → settings → approve → kill → relaunch → resume → done), but the run has failing rows: D1 (runtime stop has no blocking error) and D2 (stale approval stays pending) |
| D11 sign-in and device authorization screens | **not ticked in this run** | its own rows pass (typed-code pairing, relaunch to workspace, re-pair without 409, revocation drops access), but the gate is held closed for the whole run by the failing rows above, per the run instruction to tick only when every row passes |

`CHECKLIST.md` is unchanged: Q7 was already ticked in an earlier round and this run did
not add a feature.

## Run 5 — 2026-11-15 (D1 and D2 re-tested on the installed build)

Status: **both run-4 defects are fixed and every row passes on a packaged, installed
build.** Stopping the local runtime now blocks the window with "Local service stopped,
restarting", offers Retry and Export diagnostics, and the window reconnects by itself to
the restarted service on a new loopback port (D1). An approval that was pending when the
app was killed settles as expired after the relaunch, the approval counts drop to zero,
and the parked task can be resumed to a fresh ask that finishes with a single execution
(D2). The revoked-computer screen names the reason and offers "Sign in again".

Everything below was run against a **packaged, installed** build (never `bun run dev`).
Screenshots are in `docs/qa/screens/installed-4/`.

### Artifacts

| Field | Value |
|---|---|
| Branch | `l12-runtime-recovery`, based on `origin/main` `daaac0d`, plus the D1/D2 working tree |
| File | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | `170,499,641` bytes |
| SHA-256 | `54AD390508636D356756355F00EFF5996DA74B5CB1C47248CBBB0D7CE539C096` |
| Signature | `NotSigned` (no signer certificate on this host) |
| Baked URLs | `http://127.0.0.1:8787` (control plane), `http://127.0.0.1:5174` (site), built with `H1BOT_CHANNEL=dev`, `H1BOT_CONTROL_PLANE_URL`, `H1BOT_WEBSITE_URL`; read back from `resources/app.asar` (`build-config.json`) and from the exported diagnostics (`build.controlPlaneUrl`) |
| Install | silent `/S`, exit 0; `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe` written 15 Nov 2026, 11:04 |

Packaging again needed `--config.electronDist=D:/Temp/opencode/electron-dist` because
`electron-builder`'s Electron download fails with `read ECONNRESET` on this host.

### Environment (exactly as run)

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language 10.0.26300, x64 |
| Control plane | `apps/api` on `http://127.0.0.1:8787`, `H1BOT_PAYMENT_PROVIDER=fake`, migrations 001–005 applied |
| Database | PGlite over TCP `127.0.0.1:5433` |
| Website | `apps/web` production build served at `http://127.0.0.1:5174`, `/api/*` proxied to `:8787`, built with `VITE_API_BASE_URL=/api` |
| Test account | `s10-4-web-135706@example.test` — trial, ends 24 Nov 2026, 2 bots / 2 computers |
| Model | Base URL `http://localhost:20128/v1`, model `claude-fable-5.1`; the key was typed from `.env`, never printed and never written to a log, the database or the diagnostics export |
| App data | `%APPDATA%\ai.h1bot.desktop.dev` reused from run 4 (paired credential, settings, one bot, task history); the paired computer was revoked in the control plane before the launch below |

### Step results

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Build, hash, install the fixed build | **PASS** | `170,499,641` bytes, `54AD…C096`, `NotSigned`, local URLs inside the asar; `/S` exit 0 |
| 2 | Launch with a credential the control plane has revoked | **PASS** | `17-app-device-revoked.png` — "This computer was removed", "This computer was removed from your account. Sign in again to keep using H1bot.", "Sign in again"; no workspace, no cached plan |
| 3 | Pair again and land in the workspace | **PASS** | `02-app-paired-deeplink.png`; the deep link opens the workspace directly (no "I approved it" button), account and "Trial ends 24 Nov" visible, no offline banner |
| 4 | Start a task that needs approval, then kill the app with the ask pending | **PASS** | `08-app-approval-pending.png` (card "Approval needed", 1 of 1 steps, nothing executed), app killed with `taskkill /T /F` while the card was open |
| 5 | Relaunch: the pre-kill ask is shown | **PASS** | `09-app-after-relaunch.png` — the same card is back with Approve / Reject, workspace intact |
| 6 | Answer the pre-kill ask | **PASS** | `11-app-stale-approval-settled.png` — "Expired at 11:10" in place of the card, toast "This approval expired before it was answered.", `1 approval needed` gone (`chipsBefore=2 chipsAfter=0`), header "Paused" with a `Resume task` control, no execution |
| 7 | Continue the parked task | **PASS** | `12-app-fresh-approval.png` — `Resume task` starts the step again and a fresh ask appears (new request id, "1 approval needed"), so the task is not silently abandoned |
| 8 | Approve the fresh ask | **PASS** | `13-app-task-done.png` — "Done", "1 of 1 steps", 0 approval chips; `tier2-once.txt` exactly **1 byte** (single execution); `GET /api/tasks` → `task_0082f5d…=done` |
| 9 | Stop only the local runtime with the window open | **PASS (D1 fixed)** | `14-app-before-runtime-stop.png` then `15-app-runtime-stopped.png` — blocking screen "Local service stopped, restarting", "Nothing is being shown from a sample workspace.", buttons `Retry` and `Export diagnostics`; no mock data, no stale thread |
| 10 | Export diagnostics from the blocked screen | **PASS** | `diagnostics-run5.json` (1,742 bytes): `build.controlPlaneUrl`, `runtime.restartAttempts:1`, and the supervisor log `local server ready on port 62934` → `local server exited (code 1)` → `restarting the local server in 250 ms` → `removed a stale descriptor from pid 7940`; no token, key or signing-key material (`h1b_`, `sk-`, `approval.signingKey`, `device.token`: 0 matches) |
| 11 | Retry, then let the window reconnect | **PASS (D1 fixed)** | `16-app-runtime-recovered.png` — same window on the new loopback port (`127.0.0.1:49244`), bot, thread and "Finished" history live again; no "could not restart", no app restart needed |
| 12 | Regression gates on this tree | **PASS** | `bun run lint` 0, `bun run typecheck` 0, `bun run test` 0 (api 121 pass + 1 skip, runtime 129, runtime-server 126, desktop 274 in 34 files), `bun run build` 0, `bun run smoke:real` PASS 15/15 in 39.8 s |

Screenshots `02` and `08`–`17` are from this build; the settings and bot-dialog screens
from run 4 are not relied on here. The account and the model settings carried over from
run 4 on purpose, so this run tests the recovery fixes rather than repeating sign-up.

### What changed (run-4 defects)

**D1 — stopping the runtime now blocks, explains and recovers.**
`RuntimeServer` (`apps/desktop/src/shell/runtime-server.ts`) gained `onStopped` and
`restart()`; `IPC.localServerStatus` broadcasts `starting` / `ready` / `restarting` /
`failed` and `IPC.localServerRestart` is the Retry action
(`apps/desktop/src/shell/ipc.ts`, `main.mjs`). The preload exposes a live
`h1bot.localServer.{get,status,restart}` bridge (`preload.cjs`), and the renderer
(`apps/desktop/src/renderer/main.tsx`, `components/system/ServiceErrorPage.tsx`,
`runtime-status.ts`) replaces the workspace with the blocking screen while the service is
`restarting`/`failed`. A restarted service on a new port reloads the window onto the new
target, and the shell rewrites `Origin` to the current local-server origin.

Re-verifying D1 exposed a supervisor race that the earlier build did not show: `restart()`
could kill a half-started server, leaving a stale lease that made the replacement lose the
lock race for the whole backoff window and end on "could not restart". `restart()` now
joins an in-flight start, crash restarts go through `start()`, the readiness handshake
ignores a descriptor whose `pid` is not the spawned child, a `generation` counter drops
callbacks scheduled before `stop()`, and `launchWithRetry` shares one `restartAttempt`
budget and reports `onStopped({ willRestart: false })` when it gives up
(`apps/desktop/test/shell-runtime-server.test.ts`, 21 tests; `runtime-recovery.test.tsx`).

**D2 — a pending approval now settles instead of staying approvable.**
`DurableApprovalStore.expireOpenForTask(taskId, at, { keepBundles })`
(`packages/runtime/src/approvals/store.ts`) expires open rows and unbacked
`approval.request` events on `done` / `cancelled` / `failed` / `paused`, on
`waiting_approval` → `running` (`{ onlyEvents: true }`) and in `failTask`
(`packages/runtime/src/runtime.ts`); answering an event-only ask returns
`approval_expired`. `recoverInterrupted` no longer reclassifies waiting tasks: it sweeps
approvals and reports them as `waitingApproval`, so a restart parks the task and an
explicit resume asks afresh. The bridge settles expired and superseded rows
(`approval.expired`, `approval.resolved` with `reason:'expired'`, terminal task states,
and gate ids that are no longer live for `paused`/`queued`) and counts only live asks
(`apps/desktop/src/bridge/threads.ts`, `live.ts`). The renderer settles the row on
`approval_expired`/`unknown_approval`, shows the expired state, and offers `Resume task`
for a parked task with no live ask (`Thread.tsx`, `Workspace.tsx`); the revoked state
(`App.tsx`, `SignInPage.tsx`) offers "Sign in again".

### Observed, not a failure

- A parked task keeps the runtime state `waiting_approval`, so the bot rail reads
  "Needs approval" while the thread header reads "Paused". The approval count is 0 and no
  card can be answered; `Resume task` is the action that moves it on. This is the
  task-level "a human must act" status, not a live ask.
- The trial entitlement carries `integrations:false`, so tier-2 here is the
  `executes_code` approval (`node -e "…appendFileSync…"`), the same "step needs your
  decision before it runs" gate the messaging tool uses.

### Gate

| Gate | State | Why |
|---|---|---|
| Q8 packaged six-step journey against a live control plane | **ticked** | every row above passes on the installed build; runs 3–4 cover sign-up and model setup, run 5 re-runs pairing → bot → approval → kill → relaunch → resume → done on the D1/D2 fix build |
| D11 sign-in and device authorization screens | **already ticked in run 3** | the revoked screen now also names the reason and offers "Sign in again" (`17-app-device-revoked.png`); re-pairing from a fresh code lands in the workspace (`02-app-paired-deeplink.png`) |

## Run 7 — 2026-11-16

Status: **FAILED / BLOCKED — not release-ready.** This independently rechecks
installed `main` `53434debd77345fc1a66536616dae38a88728203`, including the run-5
recovery regressions, memory #40, voice #39 and browser #41. It makes **no product
fixes**. The report is on `s10-7-installed-evidence`; the evidence directory remains
[`docs/qa/screens/installed-6/`](../qa/screens/installed-6/README.md). That directory
name does **not** rename this run to Run 6.

**No model switch or settings save was used to bypass the blocker.** Saved settings
and shared OS-secret fingerprints were compared with the recorded baseline after
the follow-up probes. Model-dependent rows below are **BLOCKED**, not inherited
passes from run 5. The definite false-completion/export failures are recorded
separately. Q8 and D11 are explicitly held unticked despite the pairing subchecks
that passed; FB7/FB8/FB10 also remain unticked.

### Artifact provenance, installation and signing

[`release-desktop.yml` run 43808580030](https://github.com/harshithKumar12/h1-bot/actions/runs/43808580030)
was a `workflow_dispatch` on `main` at the tested commit, with **channel `dev`**.
Windows, macOS and publish jobs succeeded. The steps **Attach installers to a
tagged GitHub release** and **Mirror installers and update metadata to the
download host** were **skipped**. CI artifact creation is not proof of a public
download-host deployment or a signed release.

| Artifact actually used | Size (bytes) | Independently measured SHA-256 | Signing / install |
|---|---:|---|---|
| CI `h1bot-windows`, `h1bot-0.0.0-windows-x64.exe` | 169,124,319 | `91a46f22ba5f8c0b27ae81792f6e2d4415c465f7f7248be6724e6f524c7a3c59` | **NotSigned**, no signer certificate; `/S` exit 0; installed launch [00](../qa/screens/installed-6/00-ci-installer-launch.png) |
| Separate localhost **ON** rebuild from the same commit | 170,536,556 | `88773894f7f75394e449e1afc613cee8766d1befbb687d3cc4f945ecf7c9e12a` | **NotSigned**, no signer certificate; `/S` exit 0; installed launch [01](../qa/screens/installed-6/01-local-installer-launch.png) |

The CI Windows installer size/hash match both the `h1bot-downloads`
[`manifest`](../qa/screens/installed-6/ci-download-manifest.json) and
[`SHA256SUMS`](../qa/screens/installed-6/ci-SHA256SUMS.txt), not merely an installer
filename. Fresh measurements and installation observations are in
[`artifacts.json`](../qa/screens/installed-6/artifacts.json); the original
17:23:53Z measurement and a matching preserved ON copy were retained privately.
The ON installer is **not bit-identical to CI**: localhost API/site URLs were baked
into its asar, with `VITE_H1BOT_TRANSCRIPTION=1`. All live localhost application
results below use this **installed rebuild**, not `bun run dev` and not the CI binary.

[`CI run metadata`](../qa/screens/installed-6/ci-run.json),
[`artifact metadata`](../qa/screens/installed-6/ci-artifacts.json) and
[`channel log excerpts`](../qa/screens/installed-6/ci-channel-evidence.txt) retain the
provenance. Artifact IDs: Windows `14199253656`, downloads `14199024026`, macOS
`14200085045`. GitHub's `size_in_bytes` is an **artifact archive size**, not the
installer size above. macOS build success and manifest metadata are recorded;
macOS installation, signing/notarization and native UI acceptance were **not tested
on this Windows host**.

### Environment and preservation boundary

| Item | Actual setup |
|---|---|
| Host / app | Windows 11 Home Single Language 10.0.26300, x64; `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe`, packaged local runtime and SQLite |
| Control plane | Real `apps/api` on `http://127.0.0.1:8787`; persistent PGlite/Postgres protocol on `127.0.0.1:5433`, data directory `pgdata-s10-7`; migrations **001–003**, no `MemoryStore` or mocked account/device/entitlement routes |
| Website | Local `apps/web` production build on `http://127.0.0.1:5174`, `VITE_API_BASE_URL=/api`, `/api/*` forwarded to the real API |
| Account | Fresh `s10-7-1794831491919@example.test`, trial ending 26 Nov; one active device after re-pairing |
| Saved model | `openai-compatible`, `oc/deepseek-v4.1-flash-free`, base URL `http://127.0.0.1:20129/v1`, API only reports `hasKey:true`; `endpoint:null`, `permissionLevel:null` |
| Model transport | `:20129` forwards actual chat/model requests to real 9router `:20128`. Its scripted `/audio/transcriptions` answer is **not genuine speech recognition** and is not accepted as voice evidence |
| ON shell environment | Browser driver `1`, transcription backend `1`, browser headless `1`, allowed hosts `127.0.0.1,localhost`; updates `0`. The packaged child does not receive the feature configuration |
| Profiles | Primary `ai.h1bot.desktop.dev`; supported beta profile `ai.h1bot.desktop.beta` used for isolated missing-model and browser-OFF probes; the shared Credential Manager secrets were not changed |

See [`environment.json`](../qa/screens/installed-6/environment.json). Destructive
memory management used the labelled **QA Memory Fixture Bot**, not the original
bot. Both pre-existing marker files and all eight original memory rows were kept.
SQL entitlement expiry was temporary and restored; no OFF installer was installed.

### Journey and run-5 regression results

| Check | Run-7 outcome | Fresh evidence / limit |
|---|---|---|
| Website sign-up, sign-in and trial | **PASS** | [02 account](../qa/screens/installed-6/02-web-account.png), [02b sign-in](../qa/screens/installed-6/02b-web-signin.png); real SQL-backed API |
| Mint code and OS `h1bot://` hand-off | **PASS** | [03 code, explicitly redacted](../qa/screens/installed-6/03-web-code.png), [04 before hand-off](../qa/screens/installed-6/04-before-deeplink.png), [05 direct workspace](../qa/screens/installed-6/05-deeplink-direct-workspace.png); no manual "I approved it" acknowledgement |
| Entitlement and bot creation | **PASS** | Trial workspace and [10 bot created](../qa/screens/installed-6/10-bot-created.png); folder and restricted-shell permission visible |
| Persisted settings / write-only key | **PASS** | [06](../qa/screens/installed-6/06-settings-open.png) and [07](../qa/screens/installed-6/07-settings-saved.png) wait for the saved values; replacement-key input empty, only `hasKey:true` in the API. The filenames do not imply a new settings save |
| Successful model/tool task | **BLOCKED** | Saved model returns HTTP 429; it was not replaced with a working model |
| Controlled approval → approve → mid-task kill | **BLOCKED** | The fresh task ended Done before parking on an approval; early [11](../qa/screens/installed-6/11-approval-pending.png), [12](../qa/screens/installed-6/12-approval-approved.png) and [13](../qa/screens/installed-6/13-pre-kill-ask.png) are uncontrolled attempts, not acceptance passes |
| Relaunch → resume → fresh approval → Done exactly once | **BLOCKED** | No controlled parked task reached those conditions. `tier2-once.txt` and `run7-resume.txt` both remain **2 bytes, `xx`**; neither is evidence of exactly-once execution |
| D2 pre-kill approval settlement and counts | **BLOCKED** | A pending approval could not be established on the fresh 429 task. Run-5 settlement is not re-certified here |
| D1 automatic runtime recovery | **PASS** | [19 before stop](../qa/screens/installed-6/19-before-runtime-stop.png), [20 blocking screen](../qa/screens/installed-6/20-runtime-stopped-blocking.png), [21 recovery](../qa/screens/installed-6/21-runtime-auto-recovered.png); old workspace hidden, Retry and Export diagnostics visible; PID **18216 → 8996**, port **64366 → 52944**, observed recovery interval **44,557 ms**, settings unchanged |
| D1 Retry and actual native diagnostics export | **PASS** | [39 blocked](../qa/screens/installed-6/39-runtime-blocked-before-retry.png), [40 recovered](../qa/screens/installed-6/40-runtime-recovered-after-retry.png); Retry clicked, same window recovers, PID **9028 → 21984**, new port **60945**. [Native export](../qa/screens/installed-6/diagnostics-native.json) **1,785 bytes**, generated **2026-11-16T16:45:31.512Z**; byte-identical save receipt [here](../qa/screens/installed-6/diagnostics-native-metadata.json), not an API substitute |
| Direct workspace after full app relaunch | **PASS** | [32](../qa/screens/installed-6/32-memory-persisted-direct-relaunch.png); PID **8996 → 9028**, paired workspace opens directly, settings and fixture memory persisted |
| Offline, not expired | **PASS (semantics; wording differs)** | API stopped and restored; [42](../qa/screens/installed-6/42-control-plane-offline-not-expired.png), `online:false`, cached trial, readable history, no "Plan ended". Actual copy is **"You're offline" / "Local runtime offline"**, not literal "Not connected" |
| Expired-plan read-only history | **PASS** | Temporary real SQL expiry; [43](../qa/screens/installed-6/43-expired-plan-read-only-history.png); New bot/composer disabled, bot/task POSTs **403 `plan_expired`**, **six tasks** retained, zero new tasks; original entitlement restored. Free-fallback copy is not proof of Free-plan task eligibility |
| Device revocation | **PASS** | DELETE device **204**; [44](../qa/screens/installed-6/44-device-revoked-sign-in-again.png), "This computer was removed" / "Sign in again", workspace hidden |
| Wrong / consumed / expired code | **PASS (generic refusal)** | [45](../qa/screens/installed-6/45-pairing-wrong-code.png), [46](../qa/screens/installed-6/46-pairing-used-code.png), [47](../qa/screens/installed-6/47-pairing-expired-code.png): **400 `pairing_code_invalid`** each, intentional indistinguishable message. Expiry used a genuine SQL pairing row; screenshot inputs were cleared |
| Typed pairing and same-installation re-pair | **PASS** | [48](../qa/screens/installed-6/48-typed-code-paired-workspace.png), [49](../qa/screens/installed-6/49-same-installation-repair-no-409.png); **200**, direct workspace, one active device, no 409, settings unchanged |
| Isolated missing-model refusal | **PASS** | [50](../qa/screens/installed-6/50-isolated-missing-model-not-queued.png); beta SQLite has `modelEndpoint:null`, `model:null`, shared secret still `hasKey:true`; bot sentinel `unconfigured`, composer/Send disabled, task POST **409 `model_missing`**, **zero queued tasks**, primary settings/secrets unchanged |

Receipts: [`journey/account`](../qa/screens/installed-6/journey-account-results.json),
[`runtime/settings`](../qa/screens/installed-6/runtime-settings-results.json) and
[`isolated model`](../qa/screens/installed-6/isolated-model-results.json).

### Failure: HTTP 429 becomes Done with zero tools

**FAIL, independently of the provider availability blocker.** The unique fresh goal
requested one append to `s10-7-pending-1794845321001.txt`. Task
`task_cd7ad0d2-4447-4291-83bf-9aca49ed1057` ran from **16:08:44.220Z** to
**16:08:51.495Z**. The forwarder observed **HTTP 429 at 16:08:51.391Z**; events
10–11 contain two retryable `harness_provider.free-limit` errors (event 11 carries
`status:429`). The runtime nevertheless marks the todo done, emits `step.end`,
transitions `running → done`, and emits `task.done` with **one attempt**.

There are **16 events, zero `tool.call`, zero `tool.result`**, and the unique marker
is absent. The correlated screenshot
[`failure-pending-kill.png`](../qa/screens/installed-6/failure-pending-kill.png)
shows **Done on that exact unique goal's task strip**, while the bot header still
says Working. [Screenshot 18](../qa/screens/installed-6/18-rate-limit-marked-done.png)
is a **later `continue` task**, not the matching task, and is not substituted for it.

Retained evidence: [actual forwarded HTTP status line](../qa/screens/installed-6/429-provider-response.txt),
[complete runtime events](../qa/screens/installed-6/429-task-events.json) and
[correlation receipt](../qa/screens/installed-6/429-correlation.json). The forwarder
did not retain raw provider response headers/body; the status and runtime-mapped
error are the observations, not a fabricated raw response capture.

**Expected:** retryable 429 must receive budgeted backoff and then fail or pause
with clear messaging when the budget is exhausted. It must **never become Done
without the required tool execution**. No model change, forced success, product
patch or repeated rate-limit request was used to close the row.

### Memory #40 / FB8

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Genuine successful task-generated summary/workflow | **BLOCKED** | Model-dependent task cannot complete correctly; manually seeded rows below are not learning evidence |
| Memory generated from the zero-tool 429 task | **FAIL** | [38](../qa/screens/installed-6/38-rate-limit-created-bogus-learned-workflow.png) and [actual generated rows](../qa/screens/installed-6/429-generated-memory.json): **one summary and one proposed learned workflow**, despite no tools and no marker. Both are preserved, not confirmed or dismissed |
| Per-bot opt-in and empty state | **PASS (management only)** | Fresh labelled fixture bot, false → true, zero rows; [24](../qa/screens/installed-6/24-memory-per-bot-opt-in.png), [25](../qa/screens/installed-6/25-memory-enabled-empty.png) |
| Create/list/edit/search | **PASS (manual fixtures only)** | Four explicitly labelled fixtures created via the real installed `/api/memory` route, not a mock; [26](../qa/screens/installed-6/26-memory-manually-seeded-fixtures.png), [27 edit](../qa/screens/installed-6/27-memory-edited.png), [28 positive search: 1](../qa/screens/installed-6/28-memory-search-hit.png), [29 negative search: 0](../qa/screens/installed-6/29-memory-search-no-matches.png) |
| Workflow confirm/dismiss | **PASS (manual fixtures only)** | [30](../qa/screens/installed-6/30-memory-manual-workflow-confirm-dismiss.png); one confirmed, one dismissed, not task-generated workflows |
| Restart persistence | **PASS (manual fixtures only)** | [32](../qa/screens/installed-6/32-memory-persisted-direct-relaunch.png); four rows and opt-in survive full app kill/relaunch, settings unchanged |
| Confirmed delete / forget-all | **PASS (manual fixtures only)** | [33 confirmation](../qa/screens/installed-6/33-memory-confirm-delete.png), [34 deleted](../qa/screens/installed-6/34-memory-deleted.png): **4 → 3** only after confirmation; [35 confirmation](../qa/screens/installed-6/35-memory-confirm-forget-all.png), [36 empty](../qa/screens/installed-6/36-memory-forgotten-empty.png): **3 → 0** only after confirmation |
| Actual installed UI file export | **FAIL** | [31](../qa/screens/installed-6/31-memory-export-ui-result.png); UI says "Memory exported." but Chrome reports **`canceled`, 0 of 2,559 bytes, zero files**. [Download observations](../qa/screens/installed-6/memory-export-attempts.json) preserve failed attempts. [Separate API export](../qa/screens/installed-6/memory-manual-fixtures-api-export.json) returns four fixtures, but does **not** satisfy UI download acceptance |
| Per-bot OFF | **PASS (not global OFF)** | [37](../qa/screens/installed-6/37-memory-per-bot-off-is-not-global-off.png); fixture bot OFF/zero rows, global enabled, **five tabs still present** |
| Genuine global OFF restores original four tabs | **BLOCKED** | Packaged bootstrap uses `options.features ?? { memory: true }` (`packages/runtime-server/src/app.ts:321`); no supported packaged configuration disabled global memory. Per-bot OFF is not substituted |

[`memory-results.json`](../qa/screens/installed-6/memory-results.json) separates all
fixture operations from generation. The original bot remains memory ON with
**eight rows**; its captured 429-generated rows and existing marker files are unchanged.

### Voice #39 / FB10

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Packaged ON activation | **BLOCKED** | ON renderer and shell environment set, but **GET `/api/transcription/status` → 404 `unknown_route`**, zero recording controls; [23](../qa/screens/installed-6/23-voice-flag-on-unavailable.png), [runtime receipt](../qa/screens/installed-6/runtime-settings-results.json) |
| Real microphone recording → transcription → unsent draft | **BLOCKED** | Actual `getUserMedia({audio:true})` refused with **`NotAllowedError: Permission denied`**; no real recording/transcript/draft was produced. Scripted transcription and stub capture are not accepted |
| Bad-key-specific disabled UI | **BLOCKED** | Unmounted status route prevents the distinction; no saved model key was replaced for this probe |
| Voice-key secrecy on a genuine recording path | **BLOCKED for voice-path acceptance** | General installed secrecy scan passes, but there was no actual recording/provider request to certify |
| Genuine renderer-OFF unchanged installed UI | **BLOCKED** | OFF renderer/runtime built, but full packaging and one packaging-only retry both failed **`read ECONNRESET`** downloading Electron. [Build log](../qa/screens/installed-6/off-build.log.txt), [retry log](../qa/screens/installed-6/off-package-retry.log.txt), [receipt](../qa/screens/installed-6/off-packaging-results.json). No OFF installer was produced or installed; stale ON was not installed as OFF |

Backend OFF alone returns **404 `unknown_route`** on beta, but its installed ON
renderer still says **"Voice input could not be checked."** That is **not** proof
of genuine renderer-OFF unchanged UI. Since no OFF installer was installed, no ON
reinstallation/restoration was necessary.

### Browser #41 / FB7

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Packaged ON activation | **BLOCKED** | Browser-driver `1` in shell environment; **GET `/api/browser/session?botId=…` → 200 `{enabled:false,session:null}`**, POST that route → **404 `browser_disabled`**; [22](../qa/screens/installed-6/22-browser-flag-on-unavailable.png) |
| Navigate local fixture / live frames | **BLOCKED** | Target `http://127.0.0.1:5187/` never opens: refusal occurs before navigation; no screenshot is claimed as a live browser frame |
| Human takeover / agent action refusal with 409 / hand-back and resume | **BLOCKED** | No browser session can activate; the disabled-route 404 is not a takeover 409 |
| Per-bot browser profile isolation | **BLOCKED** | No Chromium browser sessions were created. Independent desktop beta SQLite is not browser-profile isolation evidence |
| Quit closes browser sessions/processes | **BLOCKED** | No active browser session existed to test its cleanup |
| Genuine browser-driver OFF / unchanged placeholder UI | **PASS (OFF state only)** | Existing beta profile, same installed binary, browser-driver `0`; [51](../qa/screens/installed-6/51-browser-genuine-flag-off-placeholder.png), **200 disabled/null**, open **404 `browser_disabled`**, existing placeholder, **zero controls and no session** |
| Beta shell/runtime orderly quit | **PASS (not browser-session cleanup)** | Shell PID **21276**, runtime **12348**, native dismiss exit **0**, runtime stopped and descriptor removed; [OFF receipt](../qa/screens/installed-6/feature-off-results.json) explicitly disclaims browser-session cleanup |

Source inspection identifies the packaging seam: `RuntimeServer.childEnv()`
(`apps/desktop/src/shell/runtime-server.ts:545–567`) copies a fixed OS-variable
allowlist, data paths and baked URLs, but **does not forward browser/transcription
flags or browser configuration**. Runtime browser/transcription activation reads
those absent child variables. This report records the installed behavior and seam;
it does not fix or bypass it with a separately launched development runtime.

### Secrecy, failed-driver evidence and gate

The timestamped [`secrecy/preservation receipt`](../qa/screens/installed-6/secrecy-preservation.json)
covers actual OS model/device/approval secrets, private account password/code/link
and the current loopback token across raw, JSON, URI, base64 and UTF-16 forms;
key/JWT/header/envelope patterns; runtime SQLite/WAL, captured logs, all six tasks'
events, settings/memory/API exports, native diagnostics, changed docs/evidence and
all **56 screenshot OCR results**. Positive and negative controls passed; **zero
matches**, with no credential values printed. All screenshots were also reviewed
via five contact sheets and critical images at full resolution. [03's explicit
opaque redaction metadata](../qa/screens/installed-6/screenshot-redactions.json)
records the unchanged private original, redacted-file hash and code-absence check.
Private state, secret baselines, OCR text and original code screenshot are **outside
the PR**.

Preserved driver failures are not erased or counted as passes: the isolated driver
first selected a page before window creation, then used an overly exact text
locator, then queried the wrong `/api/browser` status route. The successful
missing-model and separate correct-route browser-OFF outcomes supersede those
driver assumptions, not product defects. An earlier read-only settings preflight
returned **`secret_store_failed` / "Windows Credential Manager did not accept that
request."** at **17:06:26.749Z**; later re-pairing and repeated preservation checks
passed. Its root cause is **not established**. The failed account/memory/isolated
screens remain in the [evidence index](../qa/screens/installed-6/README.md).

Final preserved state: paired, online trial workspace, unchanged settings/shared
secret fingerprints, **six tasks**, original memory **eight/ON**, fixture memory
**zero/OFF**, captured 429 memory unchanged, both old markers **`xx`**, and the fresh
429 marker absent. No known B1/5-second harness flake was chased and no full
regression-suite result is newly claimed by this docs/evidence run.

| Checklist gate | Run-7 state | Reason |
|---|---|---|
| Q8 installed complete journey | **UNTICKED / BLOCKED** | Saved-model 429; controlled approval/crash/resume/exactly-once and D2 unavailable; false Done is a definite failure |
| D11 sign-in/device authorization | **UNTICKED / HELD** | Pairing/account subchecks passed, but no overall Run-7 acceptance tick is authorized; inherited tick is not this run's proof |
| FB7 browser | **UNTICKED / BLOCKED** | ON cannot activate; OFF-only pass does not cover navigation/frames/takeover/isolation/cleanup |
| FB8 memory | **UNTICKED / FAILED + BLOCKED** | UI export canceled, bogus zero-tool learning, successful generated memory and genuine global OFF unavailable |
| FB10 voice | **UNTICKED / BLOCKED** | Real recording/draft/bad-key and genuine installed renderer-OFF not established |

Only those five checklist rows are changed. The completed QA report is **not** a
product acceptance pass; it carries documentation and evidence only, with no product
code or fixes.

## Run 8 — 2026-11-17

Status: **FAILED / BLOCKED — not release-ready.** This independently rechecks
installed `main` `3b5185395113f32952591e23ca7c987752533d2f`, the post-#42 tree, for
model errors, memory, approval/restart, browser, voice and flag-OFF behaviour. It
makes **no product fixes**. The report is on `s10-8-installed-evidence`; all public
evidence is in [`docs/qa/screens/installed-8/`](../qa/screens/installed-8/README.md).

The CI installer is provenanced, hashed and installed. Every live application
result below uses a **separately installed localhost-URL ON rebuild of the same
commit**, not the CI binary and not `bun run dev`. The saved model was not switched
to force success; the disposable QA bots used a local scripted OpenAI-compatible
endpoint that logs each request. The original profile was only read.

**Overall.** #42's fail-closed fix is confirmed for seven non-timeout error
classes, and the hung-endpoint task also failed with zero tools. The timeout row
itself is **FAIL**, however: it ended as `model_endpoint_transport` ("could not be
reached") rather than a timeout-specific reason. A 429 followed by a valid answer
recovers and honours `Retry-After`. Checkpoint recovery and one clean pointer-only
approval decision pass. But the actual installed-UI memory export still cancels at
**0 of 3,410 bytes**, rejection leaves a `failed` task with a second open approval
and more work, and browser-ON, genuine voice, renderer-OFF, global memory OFF and a
fresh-device pairing remain unreachable. The shared `device.token` fingerprint
changed during the run, so the credential-preservation gate is **FAIL**. Q8, D11,
FB7, FB8 and FB10 remain unticked.

### Artifact provenance, installation and signing

[`release-desktop.yml` run 44023292040](https://github.com/harshithKumar12/h1-bot/actions/runs/44023292040)
was a `workflow_dispatch` on `main` at the tested commit with **channel `dev`**.
The `windows`, `macos` and `publish` jobs succeeded. The publish steps **Attach
installers to a tagged GitHub release** and **Mirror installers and update metadata
to the download host** were **skipped**, so CI artifact creation is not proof of a
public download-host deployment or a signed release.

| Artifact actually used | Size (bytes) | Independently measured SHA-256 | Signing / install |
|---|---:|---|---|
| CI `h1bot-windows`, `h1bot-0.0.0-windows-x64.exe` | 169,125,538 | `5158e8a1cf2b7a91e6a35a8fd2f7fb2ea3bf80d3705c798043481cc98f493051` | **NotSigned**, no signer certificate; `/S` exit 0; launch [00](../qa/screens/installed-8/00-ci-installer-launch.png) |
| Separate localhost **ON** rebuild from the same commit | 170,537,185 | `10bcdb7d1bc087e01883abc4f68dfe841f313bf66d6bfb3ae90be2c555f38516` | **NotSigned**, no signer certificate; `/S` exit 0; installed app exercised in [22](../qa/screens/installed-8/22-capabilities-on.png) |

The CI Windows size/hash match both the
[`manifest`](../qa/screens/installed-8/ci-download-manifest.json) and
[`SHA256SUMS`](../qa/screens/installed-8/ci-SHA256SUMS.txt), not merely a filename.
Fresh measurements are in [`artifacts.json`](../qa/screens/installed-8/artifacts.json);
provenance is in [`ci-run.json`](../qa/screens/installed-8/ci-run.json).

The ON installer is **not bit-identical to CI**. CI baked `channel=dev`,
`https://api.h1bot.app`, `https://h1bot.app` and no renderer transcription. The
tested build baked `http://127.0.0.1:8787` and `http://127.0.0.1:5174` with
`VITE_H1BOT_TRANSCRIPTION=1`. It was launched with `H1BOT_CHANNEL=prod` **only to
select the disposable profile**; that does not turn a dev-channel installer into a
prod artifact. The installed shell also set browser-driver `1`, transcription `1`,
browser headless `1` and allowed hosts `127.0.0.1,localhost`. Exact values and
sources are in
[`build-launch-configuration.json`](../qa/screens/installed-8/build-launch-configuration.json).

The renderer-OFF build is **BLOCKED**: both packaging attempts exited 1 with
`read ECONNRESET` ([attempt 1](../qa/screens/installed-8/build-local-off-attempt-1.txt),
[attempt 2](../qa/screens/installed-8/build-local-off-attempt-2.txt)). No OFF
installer was produced or installed, and stale `dist` output was not relabelled.
macOS was not installed, signed, notarized or exercised on this Windows host.

### Environment and preservation boundary

| Item | Actual setup |
|---|---|
| Host / app | Windows 11 Home Single Language 10.0.26300, x64; `%LOCALAPPDATA%\Programs\H1bot\H1bot.exe`, packaged local runtime and SQLite |
| Control plane | Real `apps/api` on `http://127.0.0.1:8787`, Postgres-protocol store on `127.0.0.1:5433`; no `MemoryStore` and no mocked account/device/entitlement routes |
| Website | Local `apps/web` production build on `http://127.0.0.1:5174`, `/api/*` forwarded to the real API |
| Account | Existing `s10-7-1794831491919@example.test`, trial ending 26 Nov; settings UI shows Computer: This computer, Bots: 1 of 2 |
| Disposable bot profile | `%APPDATA%\ai.h1bot.desktop`, selected with `H1BOT_CHANNEL=prod`; all destructive QA work stayed inside it |
| Original profile | `%APPDATA%\ai.h1bot.desktop.dev`, read-only comparison only; six tasks, three bots, eight memory rows |
| Model transport | Local scripted OpenAI-compatible endpoint on `http://127.0.0.1:20200/v1` for the disposable QA bots, with a per-request JSONL log. Not a genuine third-party model call |
| Credentials | Shared Windows Credential Manager entries for model key, device token, approval signing key and account refresh token; never printed, reset or replaced |

Because the model/device/approval secrets live in one OS store, `APPDATA` and
`--user-data-dir` do **not** isolate credentials. A fresh-device pairing test would
have replaced the shared device credential, so it was **not run** and is
**BLOCKED**. No credential was overwritten to make preservation look clean.

### Model error matrix

Every row was driven through the installed runtime of the disposable profile, with
request counts from the endpoint log, durable task state from the installed API and
SQLite, and tool execution from both events and marker bytes.

| Scenario | Requests | Retries | Tool calls / results | Terminal | Memory entries | Result |
|---|---:|---:|---|---|---:|---|
| `401-always` | 1 | 0 | 0 / 0 | `failed` (`model_endpoint_rejected`, `needsUser`) | 4 → 4 | PASS |
| `402-always` | 1 | 0 | 0 / 0 | `failed` (`model_endpoint_rejected`, `needsUser`) | 4 → 4 | PASS |
| `403-always` | 1 | 0 | 0 / 0 | `failed` (`model_endpoint_rejected`, `needsUser`) | 4 → 4 | PASS |
| `429-always` | 3 | 2 | 0 / 0 | `failed` (`model_endpoint_rate_limited`, budget exhausted) | 4 → 4 | PASS |
| `503-always` | 3 | 2 | 0 / 0 | `failed` (`model_endpoint_unavailable`, budget exhausted) | 4 → 4 | PASS |
| `empty` | 2 | 1 | 0 / 0 | `failed` (`model_endpoint_invalid_response`) | 4 → 4 | PASS |
| `malformed` | 2 | 1 | 0 / 0 | `failed` (`model_endpoint_invalid_response`) | 4 → 4 | PASS |
| `timeout` | 3 | 2 | 0 / 0 | `failed` (`model_endpoint_transport`, retry budget exhausted; expected timeout reason not observed) | 6 → 6 | **FAIL** |
| `ok-tool` (control) | 2 | 0 | 1 / 1 | `done` | 0 → 2 | PASS |
| `429-then-ok` (control) | 3 | 1 | 1 / 1 | `done` | 2 → 4 | PASS |

For every scripted error task, including the task behind the failed timeout row:
no `task.done`, no Done transition, no marker bytes, zero `tool.call` and zero
`tool.result`, and the memory entry count is unchanged, so no successful-run
summary or learned workflow was created. The hung endpoint was aborted after about
five minutes on each of three requests and scheduled two retries; the safe terminal
state does not supply the expected timeout reason. `429-then-ok` waited
**1,000 ms** for the scripted `Retry-After: 1`, then executed the one tool and
reached Done. `429-always` and `503-always` used the configured three-attempt
budget with two scheduled retries. The durable `tasks.state` rows match the API
state in every receipt.

One boundary matters for the failed timeout row. The adapter does have a
timeout-specific reason (`model_endpoint_timeout` at
`packages/harness-adapter/src/error-mapping.ts:37`); a hung socket that the
client aborts yields a transport/network vendor error instead, so that branch
was not exercised. The row is **FAIL** against its recorded expectation of a
"timed out" reason, not proof of a timeout-classification regression.

Receipts: [`model-401-always.json`](../qa/screens/installed-8/model-401-always.json),
[`model-402-always.json`](../qa/screens/installed-8/model-402-always.json),
[`model-403-always.json`](../qa/screens/installed-8/model-403-always.json),
[`model-429-always.json`](../qa/screens/installed-8/model-429-always.json),
[`model-503-always.json`](../qa/screens/installed-8/model-503-always.json),
[`model-empty.json`](../qa/screens/installed-8/model-empty.json),
[`model-malformed.json`](../qa/screens/installed-8/model-malformed.json),
[`model-ok-tool.json`](../qa/screens/installed-8/model-ok-tool.json),
[`model-429-then-ok.json`](../qa/screens/installed-8/model-429-then-ok.json) and
[`model-timeout.json`](../qa/screens/installed-8/model-timeout.json). Screenshots
capture the corresponding bot state for each scenario.

### Checkpoint, approval, restart and rejection

| Check | Run-8 outcome | Evidence / limit |
|---|---|---|
| Approve → mid-task kill → relaunch → Done exactly once | **PASS** | Checkpoint task `task_fbdecca7-14ac-4237-be76-e230ab37259e`; the gated append was approved and ran, marker exactly **`x`**, 2/2 todos done, one executed `tool.result`, no repeated completed step, no phantom badge. Shell/runtime PID **4132 → 1688**, model settings identical after restart. Recovery was automatic; an explicit Resume control was not displayed ([receipt](../qa/screens/installed-8/journey-checkpoint.json), [before](../qa/screens/installed-8/33-checkpoint-approved-before-kill.png), [after](../qa/screens/installed-8/34-checkpoint-after-relaunch.png), [settled](../qa/screens/installed-8/37-checkpoint-terminal-settled.png)) |
| Pending approval stays pending while idle | **PASS (45 s probe)** | Task `task_fb7f02bf-1014-46bf-a866-b73ed58bb634` stayed `waiting_approval` for **45 s** of API-only polling; nothing resolved, marker absent. Retained in the superseded-probe receipt, not counted as the acceptance run |
| Clean pointer-only Approve | **PASS** | Task `task_65ce5240-746c-4967-b41d-010032e56073`: exactly one open approval at decision, click **14:37:12.059Z**, `approval.resolved approved` **14:37:12.124Z**, 2 model requests, one executed tool, marker exactly **`x`**, Done, 13/13 assertions ([receipt](../qa/screens/installed-8/journey-pending.json), [pending](../qa/screens/installed-8/32-pending-approval-pending.png), [settled](../qa/screens/installed-8/37-pending-terminal-settled.png)) |
| Approval across a full app restart | **OBSERVATION, not acceptance** | After kill/relaunch, `/api/tasks/:id/approvals` returned **no rows** and the task was parked, while the conversation rendered **Resume task**. Resume issued a **fresh** approval that executed the append once, but the decision could not be attributed to a specific pointer click; it is retained as observation only ([restart capture](../qa/screens/installed-8/journey-pending-restart.json), [paused UI](../qa/screens/installed-8/35-pending-paused-after-restart.png)) |
| Reject → nothing runs → failed | **FAIL (partial)** | Rejection itself is recorded: `approval.resolved rejected` at **14:38:08.618Z**, task `failed` at **14:38:08.623Z**, marker absent, "Rejected at …" card, no phantom badge. But after `failed` the loop issued another `step.start`, `tool.call` and `approval.request` at **14:38:08.733–784Z**, leaving **`apr_1f8f8167-19fd-4b64-9b26-1e9b3ab1afcb`** open (expiry **15:08:08.783Z**) and visible to `/api/approvals` while the conversation hides it ([receipt](../qa/screens/installed-8/journey-deny.json), [pending](../qa/screens/installed-8/32-deny-approval-pending.png), [settled](../qa/screens/installed-8/37-deny-terminal-settled.png)) |
| D2 settlement and exactly-once | **PASS for the recorded runs only** | The checkpoint run settles the pre-kill approval and proves one append after recovery; the clean pending run proves one decision → one append. Broader D2 lifecycle cases are not re-certified |

Two earlier pending attempts are **not** acceptance evidence. One entered a
contaminated window where an incidental Enter activated `Resume task` and resolved
the restart-surviving approval; another crashed after the card appeared and later
recorded an approval whose attribution is unproven. Both remain in the evidence
index as failed driver attempts. The clean run above is pointer-only, with a
verified-visible window.

A read-only follow-up after the rejected approval's `expiresAt` is retained in
[`journey-deny-after-expiry.json`](../qa/screens/installed-8/journey-deny-after-expiry.json).
At **15:41:07.035Z**, well past **15:08:08.783Z**, the dangling row had
disappeared from `/api/approvals`, but the task-scoped record still read
`outcome:null`, `expired:false`, with no matching `approval.expired` event.
Disappearing from the open list is therefore **not** durable settlement; it does
not cure the post-failure tool/approval defect or turn the rejection row into a
pass.

### Memory #40 / FB8

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Successful task-generated summary/workflow | **PASS (installed runtime, QA endpoint)** | `ok-tool` and `429-then-ok` controls each added **2** entries (one summary, one proposed workflow), and the opt-in run added **2** more. Generation follows a genuinely completed task with its one tool |
| Failed runs create no successful-run memory | **PASS** | The seven passing error rows kept **4 → 4** entries; the separately failed timeout row kept **6 → 6**. No bogus zero-tool workflow was generated |
| Per-bot opt-out | **PASS (not global OFF)** | Both requests carried `hasMemoryBlock:false`, **4 → 4** entries stayed, task still Done, then opt-in was restored; both restored requests carried `hasMemoryBlock:true`, **4 → 6**, all four originals retained ([receipt](../qa/screens/installed-8/memory-controls.json)) |
| Actual installed UI file export | **FAIL** | [21](../qa/screens/installed-8/21-memory-export-ui-result.png); API returned **200** with four entries (3,410 bytes), but Chromium reports **`canceled`, `receivedBytes:0`, zero files**. The API export is not substituted ([download receipt](../qa/screens/installed-8/memory-ui-export-attempt.json), [API baseline only](../qa/screens/installed-8/memory-api-export.json)) |
| Genuine global OFF | **BLOCKED** | No supported packaged control. `packages/runtime-server/src/app.ts:321` defaults packaged features to `{ memory: true }`; per-bot OFF is a separate requirement and is not substituted |
| Retention unless Forget is chosen | **PASS** | Opt-out kept every entry; turning memory back on retained all four baseline ids. No Forget was invoked in this run |

### Voice #39 / FB10

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Packaged ON activation | **BLOCKED** | Transcription backend flag `1`, but GET `/api/transcription/status` → **404 `unknown_route`**, zero recording controls ([22](../qa/screens/installed-8/22-capabilities-on.png), [receipt](../qa/screens/installed-8/capabilities-on.json)) |
| Real microphone recording → transcription → unsent draft | **BLOCKED** | Actual `getUserMedia({audio:true})` refused with **`NotAllowedError: Permission denied`**; no real recording, transcript or draft was produced. Scripted audio was not substituted |
| Bad-key-specific disabled UI | **BLOCKED** | The status route is unmounted; no saved model key was replaced for this probe |
| Genuine renderer-OFF installed UI | **BLOCKED** | Both OFF packaging attempts failed `read ECONNRESET`; no OFF installer exists ([attempt 1](../qa/screens/installed-8/build-local-off-attempt-1.txt), [attempt 2](../qa/screens/installed-8/build-local-off-attempt-2.txt)) |

The installed composer consistently says "Voice input could not be checked." That
is not a genuine transcription or OFF-renderer pass.

### Browser #41 / FB7

| Check | Outcome | Evidence / boundary |
|---|---|---|
| Packaged ON activation | **BLOCKED** | GET `/api/browser/session` → **200 `{enabled:false,session:null}`**; POST/open → **404 `browser_disabled`**; Browser tab says "Browser control is off" ([22](../qa/screens/installed-8/22-capabilities-on.png), [receipt](../qa/screens/installed-8/capabilities-on.json)) |
| Navigate local fixture / live frames | **BLOCKED** | No session can open, so navigation never starts; no frame is claimed as a live browser view |
| Human takeover / agent refusal with 409 / hand-back and resume | **BLOCKED** | A disabled-route 404 is not a takeover 409 |
| Per-bot browser profile isolation | **BLOCKED** | No browser session or profile was created |
| Quit closes browser sessions/processes | **BLOCKED** | No active browser session existed to clean up |
| Genuine browser-driver OFF | **NOT RE-CERTIFIED** | Run 7's existing OFF-state observation is historical; this run did not produce or install a new OFF binary |

Source inspection still identifies the packaging seam:
`RuntimeServer.childEnv()` (`apps/desktop/src/shell/runtime-server.ts:109–149,545–591`)
copies a fixed OS-variable allowlist, data paths and baked URLs, but does not
forward the browser/transcription flags or browser configuration before spawning
the packaged sidecar. This report records the installed behaviour and the seam; it
does not fix or bypass it with a separately launched development runtime.

### Preservation, secrecy and failed-driver evidence

The final [`preservation-final.json`](../qa/screens/installed-8/preservation-final.json)
(15:42:59.836Z) confirms the interim result in
[`preservation-interim.json`](../qa/screens/installed-8/preservation-interim.json),
which compares the original dev profile read-only against the Run-8 start baseline:
original settings, **six tasks**, **three bots**, the entry count and every one of
the **eight memory rows** are unchanged, and the historical `tier2-once.txt` and
`run7-resume.txt` markers are still exactly **2 bytes, `xx`**; neither is claimed as
this run's exactly-once evidence. The model-key, approval-key and account
refresh-token fingerprints are unchanged. The **shared `device.token` fingerprint
differs**, so the credential-preservation check is **FAIL**. G6 is explicitly
abandoned: a fingerprint-only backup cannot restore the old token, overwriting
shared credentials was not authorised, and the failure is published rather than
hidden.

The Run-8 [secrecy receipt](../qa/screens/installed-8/secrecy-run8.json)
scans all **107** evidence and changed-doc files, the OCR text of all **46**
screenshots, and **32** read-only installed-API payloads (settings, pairing,
entitlement, bots, every task's events, memory and memory export). Exact,
JSON-escaped, URI-encoded, base64/base64url and UTF-16 forms of the shared
model/device/approval/account secrets, the private account password, pairing code
and deep link, and the current loopback token were checked together with
key/JWT/header/envelope patterns. All positive and negative controls passed and
the scan found **zero matches**. The pairing-code fields in
[03](../qa/screens/installed-8/03-web-code.png) are already covered by opaque black
rectangles, and neither OCR nor byte scanning found a code. No credential value or
OCR text is published.

Preserved driver failures are not erased or counted as passes. They include a 30 s
locator timeout while the real approval card rendered, a minimised/occluded window
where Chromium silently dropped input, `execFileSync is not defined`, an incidental
Enter activation during the restart probe, two `read ECONNRESET` packaging
failures, and one infrastructure outage where the QA endpoint was not listening.
The final acceptance runs used a verified-visible window and pointer-only
controls. Several screenshots are byte-identical duplicates saved under two names;
the [evidence README](../qa/screens/installed-8/README.md) lists them so no duplicate
is read as an independent second proof.

Final preserved state: paired trial workspace, original settings/tasks/bots/memory
and historical markers unchanged, disposable QA memory retained at **six** entries
for the QA Runtime Bot, no model switch, and no product code changed. No full
regression-suite result is newly claimed by this docs/evidence run.

| Checklist gate | Run-8 state | Reason |
|---|---|---|
| Q8 installed complete journey | **UNTICKED / BLOCKED** | Model failures now fail closed and checkpoint/pending pass, but rejection is defective, the UI memory export fails, and browser-ON/voice/global OFF remain blocked |
| D11 sign-in/device authorization | **UNTICKED / HELD** | The existing account signs in, but a fresh-device pairing cannot be tested without replacing shared OS credentials |
| FB7 browser | **UNTICKED / BLOCKED** | ON cannot activate; no navigation, frames, takeover, isolation or cleanup |
| FB8 memory | **UNTICKED / FAILED + BLOCKED** | UI export canceled at 0 bytes; global OFF has no supported control |
| FB10 voice | **UNTICKED / BLOCKED** | No transcription route, real microphone denied, no renderer-OFF installer |

Only those five checklist rows are affected and all remain unticked. This is a
docs/evidence-only change with no product code or fixes.

