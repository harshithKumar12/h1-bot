# Browser automation (FB7, the browser half of X4)

The bot drives a real Chromium page, the app shows that page, and a person can
take the wheel. This document covers what is built, what a session is allowed to
do, and what was actually run.

- Checklist: `CHECKLIST.md` FB7 (browser control and live view). X4 also covers
  computer use, which is **not** part of this work and stays unticked.
- Code: `packages/automation/src/browser/` (engine and driver),
  `packages/runtime-server/src/browser.ts` (routes and per-bot engines),
  `apps/desktop/src/renderer/components/workspace/BrowserPanel.tsx` (the tab).
- Feature flag: `browserDriver` in `packages/contracts`. Off unless
  `H1BOT_FEATURE_BROWSER_DRIVER=1` or a caller passes `features`.

## Isolation

Every bot gets **its own Chromium process and its own profile directory**:

```
<dataDir>/browser-profiles/<bot-id>/
```

- The browser is launched with `--user-data-dir=<that directory>` and never
  touches the user's default profile. Cookies, saved logins, extensions and
  autofill cannot cross between the bot and the person.
- The profile directory is created with owner-only permissions where the
  platform supports it. The bot id is reduced to `[A-Za-z0-9._-]` and the
  resolved path is checked against the profile root, so a crafted id cannot
  escape it.
- The DevTools socket binds to `127.0.0.1` on a random port that Chromium
  reports in `DevToolsActivePort` inside the profile. Nothing listens on an
  external interface.
- Two engines (two bots) never share a process, a profile or a take-over lease.

A fresh profile means the bot starts logged out. Signing in is a tier3 action
(see below) and needs a human approval every time.

## Architecture

```
browser tab (renderer)
  │  HTTP + SSE through the desktop bridge
  ▼
BrowserService                     one engine per bot, created lazily
  ▼
BrowserAutomationEngine            policy, take-over lease, live view
  ├─ BrowserGate                   classifier + permission port
  ├─ BrowserTakeoverController     one lease per session
  ├─ BrowserLiveView               frames only while someone watches
  └─ BrowserBackend (seam)
       └─ CdpBrowserBackend        launch + CDP over loopback
            ├─ ChromeLauncher      Chrome / Edge / Chromium
            └─ CdpPage             fixed snapshot script, real input events
```

The engine never speaks CDP directly. `BrowserBackend`/`BrowserPage` is the
seam, which is why the session, policy, take-over and live-view logic is tested
without launching a browser, and why a packaged Electron build can supply the
same interface over `webContents.debugger` later.

### No caller-supplied JavaScript

There is exactly one script the driver evaluates: the fixed snapshot reader in
`packages/automation/src/browser/snapshot.ts`. It tags visible interactive
elements with `data-h1bot-ref` and returns the page text plus those elements.
Nothing from a model, an API body or a caller is interpolated into a script.
Actions address a `ref` (`e12`), never a selector. The only other evaluations are
the driver's own two tiny constants that resolve a ref's bounding box and focus a
ref's field; both take the ref through a strict `^e\d{1,4}$` check.

Input is dispatched as real browser input (`Input.dispatchMouseEvent`,
`Input.dispatchKeyEvent`, `Input.insertText`), not as page script.

## What a session may do

The coarse policy table treats `browser` as tier3. `classifyBrowserAction` is the
action-aware refinement; the more demanding of the two wins, and a `deny` from the
permission port always blocks.

| Action | Tier | Notes |
|---|---|---|
| `wait` | 0 | Reads nothing; no ask |
| `scroll` | 1 | Runs now, recorded |
| `navigate` to an allow-listed host | 1 | Runs now, recorded |
| `navigate` elsewhere | 2 | Ask |
| `navigate` to a login / checkout / payment path | 3 | Ask always |
| `click` a described, ordinary element | 2 | Ask |
| `click` a submit / password element, or a label like Sign in / Buy / Delete | 3 | Ask always |
| `click` a ref the last snapshot did not describe | 3 | Effect unknown |
| `type` into an ordinary field | 2 | Ask |
| `type` into a password / card / secret field | 3 | Ask always |
| `press` Enter | 3 | Usually submits |
| `press` any other supported key | 2 | Ask |
| non-http(s) URL, embedded credentials, invalid URL | 4 | Hard block |
| unknown action | 3 | Not in the vocabulary |

A tier2/tier3 action from an **agent** goes through
`PermissionPort.requestApproval`; a refusal stops it before it runs. A **person**
acting while holding take-over is consent in person: tier2/tier3 run without a
second prompt, tier4 still blocks, and everything is recorded.

`allowedHosts` (optional per session) is a hard boundary checked *before* any
approval: a navigation outside it fails with `browser_host_not_allowed`.

Audit records carry the action, tier and decision, the element ref, and a URL
with its query string stripped. Typed text is never recorded.

## Human take-over

`BrowserTakeoverController` holds one lease per session:

- `begin` fails if anyone already holds it.
- While it is held, **agent** actions fail with `browser_takeover_active`
  (HTTP 409). This includes reads that dispatch, so a task cannot race the
  person.
- Screenshots and live frames stay available, so the app can show what the
  person is doing.
- Only the holder can `end` it. A different id gets
  `browser_takeover_not_held`.
- Closing the session or the server releases the lease.

The human takes over in the browser window itself; the panel is a viewer plus the
hold/hand-back control, not a second remote control surface.

## Live view

Frames are screenshots of the bot's own browser, captured **only while a
subscriber is attached**. `BrowserLiveView` keeps one timer per session, starts it
on the first subscriber, stops it on the last, and never writes a frame to disk or
to a task event. `GET /api/browser/live` forwards frames as SSE; the desktop
bridge decodes each one and sets it as the image in the Browser tab.

## Routes

All routes are on the loopback server, behind the usual bearer token, and inert
when `browserDriver` is off.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/browser/session?botId=` | `{ enabled, session }` |
| `POST` | `/api/browser/session` | Open (or return) the bot's session |
| `POST` | `/api/browser/session/close` | Close it and release the lease |
| `POST` | `/api/browser/act` | One action (`navigate`, `click`, `type`, `press`, `scroll`, `wait`) |
| `GET` | `/api/browser/screenshot?botId=` | One PNG frame |
| `POST` | `/api/browser/takeover/begin` | Take the lease |
| `POST` | `/api/browser/takeover/end` | Hand it back |
| `GET` | `/api/browser/live?botId=` | SSE frame stream |

With the flag off, `GET /api/browser/session` still answers
`{ "enabled": false, "session": null }` and mutations fail `404
browser_disabled`. The Browser tab renders that state instead of pretending.

## Using a real browser

The web app ships no browser binary and downloads none.

- `findBrowserExecutables()` looks for an installed Chrome, Edge or Chromium
  (`H1BOT_BROWSER_EXECUTABLE` / `CHROME_PATH` override the search).
- Sessions launch **headed** by default so a person can watch and take over;
  `H1BOT_BROWSER_HEADLESS=1` runs headless (tests use it).
- A packaged Electron build should use Electron's own Chromium over
  `webContents.debugger` instead of an external executable: zero added bytes, no
  third-party download, in-process lifetime. That backend is not written here
  because **no Electron binary is present on this machine**, so it could not be
  run. It is a seam, not a claim.

## Tests and what was run

| Suite | Result |
|---|---|
| `packages/automation` (`bun test`) | 457 pass / 1 skip / 0 fail (skip = opt-in real browser) |
| `packages/runtime-server` (`bun test`) | included above |
| `apps/desktop` (`vitest run`) | see `docs/PROGRESS.md` for the run on this branch |
| Real Chromium e2e (`H1BOT_BROWSER_E2E=1`) | **1 pass / 0 fail**, 12 assertions, 12.7 s |

The e2e serves a local fixture on `127.0.0.1`, drives it in a throwaway profile,
and checks snapshot, typing, clicking, a PNG screenshot, a take-over refusal and a
navigation. It is opt-in so CI without a browser stays green:

```powershell
$env:H1BOT_BROWSER_E2E='1'
bun test packages/automation/test/browser/real-browser.test.ts
```

The run needed a retry loop to delete the throwaway profile: Chromium helper
processes can hold a file for a moment after exit, and Bun's `rmSync` retry
options were not effective there. No Chromium process was left behind (checked
with `Win32_Process`).

## Limits

- **Computer use is not implemented.** X4 asks for browser *and* computer; only
  the browser half is here, so X4 stays unticked.
- **No Electron-hosted run.** The packaged path is designed but unrun; there is no
  Electron binary on this machine.
- **No persistent session state.** A session is a process plus an ephemeral
  lease; nothing is stored in SQLite and no migration number is consumed (see
  `docs/MIGRATIONS.md`).
- **One page per session.** Tabs, downloads, file pickers and permission prompts
  are out of scope; a page that needs them is a follow-up, not a silent gap.
