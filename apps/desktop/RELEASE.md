# Releasing the desktop app (K1–K5)

This file is the release runbook for S9. It describes what the packaging code does,
which repository secrets it expects, and what has **not** been verified on this
machine. The version stays `0.0.0` until the release owner bumps
`apps/desktop/package.json`: with `0.0.0` every real update comparison is a no-op.

## Commands

```bash
cd apps/desktop
bun run build          # tsc (renderer + shell) and vite build -> dist/renderer, dist/shell
bun run package:win    # NSIS installer, x64
bun run package:mac    # .app, .dmg and .zip for the host arch (macOS host only)
bun run package        # electron-builder for the current host
bun run dev:app        # Electron against the Vite dev server on :5273
```

`package*` always rebuilds first. Output goes to `apps/desktop/dist/installers`.
`electron-builder` never publishes by itself here (`--publish never`); the release
workflow uploads and mirrors the artifacts.

The build uses the square icon at `resources/icon.png`. `bun run icons` generates
the full set from the single brand source `assets/brand/app-icon.png`:
`resources/icon.png` (1024 px), `resources/icon.ico` (16–256 px, 7 entries),
`resources/icon.icns` (16–1024 px PNG entries), `resources/taskbar.png` (256 px)
and `resources/tray.png` / `tray@2x.png` (32/64 px). The script exits non-zero
and writes nothing if `assets/brand/app-icon.png` is missing, so the checked-in
PNG placeholder stays in place in that case. When the generated `.ico`/`.icns` are
present, `electron-builder.config.ts` uses them for the Windows and macOS targets;
otherwise it falls back to `resources/icon.png`. The current source file is the
brand mark (white circle with "h1bot.") composited on the `#2E0A0E` maroon square,
1024×1024.

macOS packaging must run on macOS.

## Channels

`H1BOT_CHANNEL` selects the bundle id, update feed and channel. The visible
product name is exactly **H1bot** on every channel — window title, installer,
Start menu entry and desktop shortcut. Channels differ only by app id and the
per-user data folder derived from it, never by a "Dev" or "Beta" suffix in a
visible name. Anything unrecognised (including unset) is `dev`, so a local build
can never masquerade as production.

| Channel | `H1BOT_CHANNEL` | App id / AppUserModelId | Product name | Data folder (`%APPDATA%`) | Update feed | Update channel |
|---|---|---|---|---|---|---|
| dev | `dev` (default) | `ai.h1bot.desktop.dev` | H1bot | `ai.h1bot.desktop.dev` | `https://updates.h1bot.app/dev` | `dev` |
| beta | `beta` | `ai.h1bot.desktop.beta` | H1bot | `ai.h1bot.desktop.beta` | `https://updates.h1bot.app/beta` | `beta` |
| prod | `prod` (or `stable`, `latest`) | `ai.h1bot.desktop` | H1bot | `ai.h1bot.desktop` | `https://updates.h1bot.app/prod` | `stable` |

The data folder is `<appData>/<appId>` (`channelDataDir` in
`src/shell/channels.ts`) and is set before the single-instance lock, so dev,
beta and prod can run side by side without sharing a database, lock file or
token. It is a filesystem path, never a user-visible name.

`H1BOT_UPDATE_URL` overrides the feed root (for a staging mirror). The channel
decides whether update signatures are enforced: `verifyUpdateCodeSignature` is on
for beta/prod and off for dev, which is unsigned on purpose.

## Native window chrome

Windows uses `titleBarStyle: 'hidden'` with a native `titleBarOverlay` instead
of the frameless window and the fake mac-style dots. The overlay is
**transparent** (`color: 'rgba(0, 0, 0, 0)'`) with **white** symbols
(`symbolColor: '#FCFFFF'`) and height 40; the values come from
`dist/shell/theme.json`, which `scripts/build-config.mjs` writes from
`@h1bot/design-tokens`, together with the opaque `windowBackground`
(`#2E0A0E`) used as the `BrowserWindow` `backgroundColor`. The page paints the
strip in `--maroon-900`, so the OS symbols sit on the app background rather than
an OS-painted bar.

macOS uses `titleBarStyle: 'hiddenInset'`, so the OS draws the traffic lights
over the page; the same injected stylesheet applies (fake dots hidden, 40 px
reserved). Linux keeps the frameless window with the in-page controls.

The preload exposes `h1bot.platform`, `h1bot.nativeWindowControls`
(`{overlay, inset, height}`), the legacy `h1bot.titleBar` (`overlay`, `height`)
alias, and the synchronous globals `__H1BOT_PLATFORM__` /
`__H1BOT_NATIVE_WINDOW_CONTROLS__` / `__H1BOT_TITLEBAR__`. On Windows and macOS
the shell injects a stylesheet that reserves the strip height at the top of
`.stage`, hides `.traffic`, and styles `#h1bot-titlebar-drag`; the preload adds
that transparent drag strip so the window can still be moved from the top edge
without covering the native controls. The open and close animations remain the
shell's native window motion (`src/shell/window-motion.ts`), unchanged by the
overlay.

## Windows installer (K1)

- NSIS, per-user (`oneClick: false`, `perMachine: false`), install directory
  selectable, desktop and Start Menu shortcuts, app data kept on uninstall.
- The installed executable, window title, installer product name, Start menu
  entry and desktop shortcut are all `H1bot` (`H1bot.exe`, `H1bot.lnk`). The
  uninstaller is `Uninstall H1bot.exe`.
- `resources/installer.nsh` rewrites the `h1bot://` protocol registration to the
  freshly installed executable and removes it on uninstall. electron-builder
  writes the initial handler from `protocols` in `electron-builder.config.ts`.
- Artifact: `h1bot-<version>-windows-<arch>.exe` plus `.exe.blockmap` and
  `latest.yml` for the updater.
- Signing uses electron-builder's standard variables, mapped in CI from
  `WINDOWS_CERTIFICATE` (base64 `.pfx` or a URL) and
  `WINDOWS_CERTIFICATE_PASSWORD` to `CSC_LINK` / `CSC_KEY_PASSWORD`. Without the
  secrets the build is unsigned and `latest.yml` has no publisher signature; beta
  and prod builds then reject updates (`verifyUpdateCodeSignature`).

## macOS installer (K2)

- `.app`, `.dmg` and `.zip` for the host architecture. The `.zip` is what
  `electron-updater` downloads; the `.dmg` is what the website serves.
- **Not universal yet.** `package:mac` asks electron-builder for a universal
  (`x64` + `arm64`) app, but `scripts/build-runtime.mjs` bundles the host Bun
  binary and the host `@opencode/pty-<platform>-<arch>` package, both
  single-arch, so the lipo merge cannot succeed. CI therefore builds the
  runner's own arch with the same steps as `package:mac` and uploads that
  `.dmg`. Making it true universal needs both Bun binaries and both PTY
  packages shipped side by side and chosen at run time from the manifest.
- Hardened runtime with `resources/entitlements.mac.plist` (JIT and unsigned
  executable memory, both required by V8). The app is not sandboxed.
- Artifact: `h1bot-<version>-macos-<arch>.dmg`, matching `.zip`, blockmaps and
  `latest-mac.yml`.
- Signing: `MACOS_CERTIFICATE` + `MACOS_CERTIFICATE_PASSWORD` map to
  `CSC_LINK` / `CSC_KEY_PASSWORD` in CI. Without them the build is unsigned on
  purpose and `CSC_IDENTITY_AUTO_DISCOVERY` is off, so a stray keychain
  identity on the runner cannot half-sign it.
- Notarization runs from `scripts/notarize.mjs` as the electron-builder
  `afterSign` hook (`notarize: false` in the config, so builder does not try its
  own). It supports, in order:
  1. `APPLE_KEYCHAIN_PROFILE` — a `notarytool` keychain profile already installed
     on the runner;
  2. `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`;
  3. `APPLE_API_KEY` (path to the `.p8`) + `APPLE_API_KEY_ID` +
     `APPLE_API_ISSUER`.
  With none of them the hook logs one line and leaves the build signed but not
  notarized. `H1BOT_REQUIRE_NOTARIZE=1` turns that into a hard failure; the
  release workflow sets it for `v*` tag builds, and `H1BOT_SKIP_NOTARIZE=1`
  disables the hook explicitly. Passwords are never printed or included in thrown
  errors.

## Updater and version channel (K4)

`electron-updater` with a generic feed, wired in `src/shell/updater.ts` and
started by `src/shell/main.mjs`:

- Installed beta/prod builds check 10 s after launch, then every 6 h; downloads
  happen automatically and install on quit (or from the renderer's update
  action).
- Dev builds never check unless `H1BOT_UPDATES=1` is set (a smoke-test escape
  hatch; it does not change the channel). `H1BOT_UPDATES=0` disables checks.
- A missing `electron-updater` module disables updates with one warning; the
  window still opens.
- Feed files the mirror must serve next to the installers: `<channel>.yml` for
  Windows and `<channel>-mac.yml` for macOS (electron-updater requests the
  channel name the app sets: `dev.yml`, `beta.yml` or `stable.yml`), plus the
  `.zip` on macOS and the `.blockmap` files for differential downloads.
- `app.getVersion()` is `0.0.0` until the release owner bumps the package
  version; an installer and feed entry with the same version is never offered as
  an update.

## Browser → app hand-off (K3)

The website returns the user to the desktop app with one of:

```
h1bot://pair?code=ABCD2345
h1bot://pair/complete?code=ABCD2345
h1bot://auth?code=ABCD2345
h1bot://auth/callback?code=ABCD2345
```

Rules enforced in `src/shell/deep-link.ts`:

- Only the `h1bot` scheme, only the `auth`/`pair` hosts and their `/complete` or
  `/callback` paths.
- Exactly one `code`, trimmed and uppercased, matching `^[A-Z0-9]{4,64}$`.
- An optional `state` (≤ 200 chars of `[A-Za-z0-9._~-]`) echoed to the renderer.
- No session token, credentials, port or URL userinfo are accepted. Anything
  that does not match is dropped as if it were a typo.

The installer writes the OS handler (Windows registry via NSIS, macOS via the
bundle's `CFBundleURLTypes`); the packaged app also calls
`app.setAsDefaultProtocolClient('h1bot')` at startup for dev. A second launch
(`second-instance` on Windows/Linux) and the macOS `open-url` event both forward
the link; links that arrive before the renderer is ready are queued and flushed
on `did-finish-load`. The renderer shows the handed-off code on the device screen
and does not mint a replacement.

## Download hosting (K5)

The API signs short-lived download URLs; it does not host binaries. After both
installers exist:

```bash
node apps/desktop/scripts/publish-downloads.mjs apps/desktop/dist/installers apps/desktop/dist/downloads
```

The script writes:

- `manifest.json` — version, channel, `publishedAt`, base URL and both files with
  size and SHA-256;
- `SHA256SUMS`;
- `downloads.env` — the exact variables `apps/api/src/config.ts` reads:
  `H1BOT_DOWNLOAD_VERSION`, `H1BOT_DOWNLOAD_BASE_URL`,
  `H1BOT_DOWNLOAD_WINDOWS_FILE`, `H1BOT_DOWNLOAD_WINDOWS_SHA256`,
  `H1BOT_DOWNLOAD_MACOS_FILE`, `H1BOT_DOWNLOAD_MACOS_SHA256`.

Take the values from `downloads.env` and set them in the API deployment. The
signing secret (`H1BOT_DOWNLOAD_SECRET`) stays in the API environment only; no
release artifact contains it.

The file names are fixed by `electron-builder.config.ts`:
`h1bot-<version>-windows-<arch>.exe` and `h1bot-<version>-macos-<arch>.dmg`.
If several architectures exist, the script prefers `universal`, then `x64`, then
`arm64`.

## CI

`.github/workflows/desktop-checks.yml` runs on desktop-related pushes and pull
requests: `bun install --frozen-lockfile` with `ELECTRON_SKIP_BINARY_DOWNLOAD=1`,
then `lint`, `typecheck`, `test`, `build`.

`.github/workflows/release-desktop.yml` runs on `v*` tags or by hand
(`channel`, `require_notarize` inputs). Both build jobs install the root
workspace **and** the nested `packages/opencode-core` workspace before packaging:
the vendored tree is not in the root workspaces, so the root install alone leaves
it without `node_modules` and `build:runtime` cannot resolve `effect`, `ws` or the
PTY packages.

1. `windows` builds the NSIS installer, writes its SHA-256 next to it
   (`<installer>.exe.sha256`, `sha256sum` format) and uploads both with
   `<channel>.yml`;
2. `macos` builds the DMG/ZIP for the runner's arch, signs and notarizes when the
   secrets exist, and uploads them with `<channel>-mac.yml` and a `.dmg.sha256`;
3. `publish` merges both, writes the download manifest, attaches everything to a
   tagged GitHub release, and mirrors to the download host when
   `H1BOT_DOWNLOAD_SSH_KEY` (secret) and `H1BOT_DOWNLOAD_HOST` (variable) exist.
   The optional variables `H1BOT_DOWNLOAD_USER` (default `h1bot`) and
   `H1BOT_DOWNLOAD_PATH` (default `/srv/downloads`) select the remote path;
   `H1BOT_DOWNLOAD_BASE_URL` overrides the public base URL.

Secrets to add before the first tagged release:
`WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`, `MACOS_CERTIFICATE`,
`MACOS_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`,
`APPLE_TEAM_ID`, and optionally `APPLE_KEYCHAIN_PROFILE` or the
`APPLE_API_KEY*` trio plus `H1BOT_DOWNLOAD_SSH_KEY`.

## Not verified on this machine

This worktree has no code-signing certificate and no Apple credentials, so the
following are implemented and unit-tested but were not executed end-to-end here:

- Producing and installing a real `.dmg` and launching it on macOS (the Windows
  `.exe` path is recorded in `docs/release/ACCEPTANCE.md`);
- Signing, notarizing and stapling a macOS build;
- The real `h1bot://` registration round trip from a browser on either OS;
- A live update check against `updates.h1bot.app` (there is no 0.0.0 feed);
- The Linux/Windows `second-instance` and macOS `open-url` delivery paths;
- macOS native traffic lights (`titleBarStyle: 'hiddenInset'`): implemented and
  unit-tested, but not runnable on this Windows host.

The generated `.ico`/`.icns`/tray/taskbar icons **were** produced for this build
from `assets/brand/app-icon.png`; see `docs/release/ACCEPTANCE.md`.

The manual smoke test is: install the artifact, sign in, pair through the
website, follow the `h1bot://pair?code=…` link back, open and close the window
(including Alt+F4 / Cmd+W) and confirm a bumped beta build offers an update.
