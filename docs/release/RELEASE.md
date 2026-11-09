# Release evidence — signing and artifacts

Owner: S10 (QA / release candidate). Written from measurements on the build host,
not from intent. If a sentence here cannot be reproduced by the command next to
it, treat it as a bug in this document.

Environment of record: Windows 11 x64, Bun 1.4.4, electron-builder 26.15.7,
desktop version `0.0.0`, `H1BOT_CHANNEL` unset (so the `dev` channel).

---

## 1. Windows installer (K1): **unsigned**

### 1.1 What was produced

Built with:

```powershell
bun run --cwd apps/desktop package:win
# = bun run build && bunx electron-builder --win --x64 --publish never --config electron-builder.config.ts
```

| Field | Value |
|---|---|
| Artifact | `apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe` |
| Size | 121,542,126 bytes |
| SHA-256 | `DE53CEAA45A6805B33318E0C0FAF3BE65EB57C6672CDB143DAB48BEAFC015B26` |
| Channel | `dev` (default; no `H1BOT_CHANNEL`) |
| Authenticode | **NotSigned** |

Two builds were measured in this session from the same sources. The one on disk
now is the row above; the earlier build was 121,458,956 bytes with SHA-256
`E29540A20B43CEEC17B3E33E06691291F3365376BD277FD0587AEB9E613E44B7`. Both report
`NotSigned` with no signer certificate, so the difference is packaging
non-determinism, not signing. Treat the hash as a pointer to the artifact you
measured, never as a constant: rebuilding always changes it.

### 1.2 Exact signature state

```powershell
Get-AuthenticodeSignature 'apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe'
```

```
Status                 : NotSigned
StatusMessage          : ... is not digitally signed.
SignatureType          : None
IsOSBinary             : False
SignerCertificate      :
TimeStamperCertificate :
```

The packaged executable inside the installer is unsigned too:

```powershell
Get-AuthenticodeSignature 'apps/desktop/dist/installers/win-unpacked/H1BOT Dev.exe'
# Status: NotSigned, SignatureType: None, SignerCertificate: (empty)
```

The generated update metadata carries no publisher identity either — there is no
`publisherName` or `signature` key in `dist/installers/dev.yml`.

### 1.3 Why it is unsigned

`electron-builder` signs through the standard `CSC_LINK` / `CSC_KEY_PASSWORD`
environment variables (mapped in `.github/workflows/release-desktop.yml` from
`WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD`). Neither variable was
set and no certificate is installed on the build host, so electron-builder ran
with no signing material and emitted an unsigned executable. This is not a
reported success that silently skipped signing: the artifact itself proves the
absence of a signature, and `dev.yml` has no publisher field.

During QA a throwaway self-signed `CN=H1Bot Dev` certificate was generated on
this host, exported to a `.pfx` in the worktree, and a build was run to see
whether electron-builder would pick it up. The rebuilt artifact is still
`NotSigned`, so nothing from that experiment reached a binary. The certificate
was removed from the certificate store and the `.pfx` was deleted; a self-signed
certificate would not be shippable anyway (see section 2).

**The installer is unsigned, not self-signed.** `SignatureType: None` with an
empty `SignerCertificate` means there is no signature at all, not a bad one, and
no `.pfx`/`.p12` remains in the tree.

### 1.4 What that means in practice

- **SmartScreen / reputation:** an unsigned `.exe` triggers "Windows protected
  your PC" for users who download it in a browser. The installer still runs after
  "More info → Run anyway".
- **Updates:** `electron-builder.config.ts` sets
  `verifyUpdateCodeSignature: channel !== 'dev'`. The `dev` channel therefore
  accepts an unsigned build; `beta` and `prod` require a publisher signature and
  will refuse an unsigned update payload.
- **Verdict:** an unsigned installer is acceptable **only** for internal
  acceptance/testing on the `dev` channel. It must not be published as `beta` or
  `prod`, and `h1bot-*.exe` from this host is not a release candidate artifact.

---

## 2. Adding a real Windows code-signing certificate

A real signature has to chain to a publicly trusted CA and carry an RFC 3161
timestamp. A self-signed certificate, a locally generated CA, or a certificate
whose chain is not trusted will still report `UnknownError`/`NotTrusted` and will
not clear SmartScreen.

### 2.1 Obtain the certificate

Since June 2023 all publicly trusted code-signing certificates must keep their
private key in FIPS 140-2 Level 2 (or higher) hardware. Choose one:

| Option | How it works | Fits electron-builder how |
|---|---|---|
| **Cloud HSM / signing service** (Azure Trusted Signing, DigiCert KeyLocker, SSL.com eSigner, Sectigo) | The CA holds the key; you authenticate with a service identity | Needs a signing hook or `win.azureSignOptions`; see 2.3 |
| **Hardware token / HSM** (USB token or on-prem HSM) | Private key never leaves the device | Sign on a Windows host that has the token, or via a signing service |
| **PFX on a protected runner** | Older allowance, often OV certs already issued | Simplest: `CSC_LINK` + `CSC_KEY_PASSWORD` |

For the smallest change to this repo, a PFX (or a base64-encoded PFX in
`CSC_LINK`) is enough. For a long-lived release pipeline, prefer a cloud signing
service so the private key is never copied into CI secrets.

### 2.2 Wire it into CI (PFX / base64 route)

1. Export the certificate **including its private key** as `.pfx` (PKCS#12).
2. Base64-encode it (single line):

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes('h1bot-codesign.pfx')) | Set-Content -NoNewline cert.b64
   ```

3. Add repository secrets (Settings → Secrets and variables → Actions):
   - `WINDOWS_CERTIFICATE` — contents of `cert.b64`
   - `WINDOWS_CERTIFICATE_PASSWORD` — the PFX password
4. Delete the local files and the `cert.b64` copy. Never commit a `.pfx`, `.p12`,
   `.pem` or password; `.gitignore` already blocks `*.pem` / `*.key` / `.env*`.
5. `release-desktop.yml` already maps them:

   ```yaml
   env:
     CSC_LINK: ${{ secrets.WINDOWS_CERTIFICATE }}
     CSC_KEY_PASSWORD: ${{ secrets.WINDOWS_CERTIFICATE_PASSWORD }}
   ```

   No code change is needed for the PFX route.

### 2.3 Wire a cloud signing service (Azure Trusted Signing example)

Electron-builder 26 supports `win.azureSignOptions`. It requires a config change
in `apps/desktop/electron-builder.config.ts` (S9-owned) plus CI variables:

```ts
win: {
  // ...
  azureSignOptions: {
    endpoint: process.env.AZURE_TRUSTED_SIGNING_ENDPOINT,
    codeSigningAccountName: process.env.AZURE_TRUSTED_SIGNING_ACCOUNT,
    certificateProfileName: process.env.AZURE_TRUSTED_SIGNING_PROFILE,
    // publisherName is taken from the certificate; keep it in sync with the app name
  },
}
```

Secrets/variables to add: `AZURE_TRUSTED_SIGNING_ENDPOINT`,
`AZURE_TRUSTED_SIGNING_ACCOUNT`, `AZURE_TRUSTED_SIGNING_PROFILE`, plus the
federated credential or `AZURE_CLIENT_ID`/`AZURE_TENANT_ID`/`AZURE_CLIENT_SECRET`
that the signing action uses. This is **not implemented in this branch**; it is
the documented path, not a claim that it works.

Other services (KeyLocker, eSigner) sign a file through their own CLI/API, so
they need an electron-builder `sign` hook (`win.sign`) or a post-build step. Add
that only with a test that fails when signing is missing (see 2.5).

### 2.4 Build and verify

```powershell
$env:H1BOT_CHANNEL = 'prod'          # or 'beta'
$env:CSC_LINK = 'base64-or-path-to.pfx'
$env:CSC_KEY_PASSWORD = '<password>' # from the secret store, never a file in the repo
bun run --cwd apps/desktop package:win

Get-AuthenticodeSignature 'apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe' |
  Format-List Status, SignerCertificate, TimeStamperCertificate
# Status                 : Valid
# SignerCertificate      : CN=..., O=..., C=...
# TimeStamperCertificate : CN=..., O=...
```

Also verify with the Windows SDK tool:

```powershell
signtool verify /pa /v apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe
```

A correct result includes `Successfully verified` and a timestamp. Then inspect
`dist/installers/<channel>.yml`: a signed build carries a `publisherName` that
matches the certificate subject, and electron-updater compares it on download.

### 2.5 Make CI refuse an unsigned release

Add a step **after** the packaging step in `.github/workflows/release-desktop.yml`
(there is no such gate today):

```yaml
- name: Refuse an unsigned beta/prod installer
  if: env.H1BOT_CHANNEL != 'dev'
  shell: pwsh
  run: |
    $exe = Get-ChildItem apps/desktop/dist/installers/*.exe | Select-Object -First 1
    $sig = Get-AuthenticodeSignature $exe.FullName
    if ($sig.Status -ne 'Valid') {
      throw "Installer is $($sig.Status); beta/prod releases must be signed."
    }
```

Without that gate, a missing secret silently produces an unsigned artifact (as
it did here) — the failure mode this document exists to stop.

---

## 3. macOS installer (K2): not built here

- No macOS host and no Apple Developer ID certificate were available on this
  machine, so **no `.dmg` or `.zip` was produced or notarized** in this branch.
  `apps/desktop/RELEASE.md` documents the signing/notarization hooks.
- A CI job that builds the `.dmg` on a macOS runner, unsigned when the Apple
  secrets are absent, is `.github/workflows/qa-release.yml` (added with this
  document). It proves the packaging path and produces an artifact for the
  manual acceptance test in `docs/release/ACCEPTANCE.md`; it is **not** a
  production-signed build unless `MACOS_CERTIFICATE` and the notarization
  secrets are present.

---

## 4. Reproduce this report

```powershell
# 1. Confirm the artifact on this host
Get-FileHash apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe -Algorithm SHA256
Get-AuthenticodeSignature apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe

# 2. Confirm no signing metadata in the update feed
Select-String -Path apps/desktop/dist/installers/dev.yml -Pattern 'publisherName|signature'

# 3. Confirm the release workflow only signs when the secrets exist
Select-String -Path .github/workflows/release-desktop.yml -Pattern 'WINDOWS_CERTIFICATE'

# 4. Confirm no local signing identity was left behind (expect no output)
Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -match 'H1Bot'
```

If the artifact hash changes, this document is stale: rebuild, re-hash, and
replace the table in §1.1. A rebuild also changes the hash by design, so a
mismatch is only a signing problem if `Get-AuthenticodeSignature` changes too.
---

# L4 release notes: packaged local runtime

This is the L4 addendum to `apps/desktop/RELEASE.md` (the S9 packaging runbook).
It covers what changed to make the packaged app start its own local runtime
server, and how that build was produced and verified. Acceptance results and
screenshots are in `docs/release/ACCEPTANCE.md`.

## What changed

The S9 shell created the window and loaded packaged files but never started the
agent engine. L4 adds:

- `packages/runtime-server/src/desktop-entry.ts` — sidecar entry point that
  starts the loopback server and prints one `{"type":"ready",…}` line (or
  `{"type":"failed",…}`).
- `apps/desktop/src/shell/runtime-server.ts` — supervisor: spawn, ready
  handshake, descriptor read, adopt-existing, restart with backoff, polite
  shutdown and kill, stale-descriptor recovery, log redaction, curated
  environment.
- `apps/desktop/scripts/build-runtime.mjs` — builds the shipped runtime tree.
- `apps/desktop/scripts/build-config.mjs` — emits `dist/shell/build-config.json`
  with the control-plane and website URLs at build time.
- `packages/runtime-server/src/server.ts` — serves the built UI on `/` next to
  the API.
- `apps/desktop/src/shell/main.mjs` — starts the supervisor, loads the UI from
  the server, restates `Origin` for local-server requests, shows
  `startup-error.html` when the server cannot start.
- `apps/desktop/src/shell/preload.cjs` — injects `__H1BOT_LOCAL_SERVER__`,
  `__H1BOT_PACKAGED__`, `__H1BOT_PLATFORM__`,
  `__H1BOT_NATIVE_WINDOW_CONTROLS__` synchronously, exposes the `startup.*`
  bridge, and adds the title-bar drag strip.
- `apps/desktop/src/shell/window-chrome.ts` — per-platform native window
  controls (`nativeWindowControls`), theme reader and injected CSS (no renderer
  edit).
- `apps/desktop/src/shell/channels.ts` — one visible product name (`H1bot`) and
  per-channel data folders derived from the app id.
- `apps/desktop/scripts/make-icon.ps1` — generates `.ico`, `.icns`, taskbar and
  tray icons from `assets/brand/app-icon.png`, failing loudly when it is absent.

Renderer changes are limited to the packaged-vs-mock gate in
`apps/desktop/src/renderer/main.tsx` and the matching type in
`native-window.ts`; the UI itself is untouched.

## Window chrome, name and icons

Windows no longer uses the frameless window with the fake red/yellow/green dots.
The main process creates the window with `titleBarStyle: 'hidden'` and a native
`titleBarOverlay`. The overlay is **transparent**
(`color: 'rgba(0, 0, 0, 0)'`) with **white** symbols (`symbolColor: '#FCFFFF'`,
the `colors.white` design token) and height 40; the page body paints the strip
itself in maroon (`--maroon-900` = `#2E0A0E`), so the OS symbols sit on the app
background instead of an OS-painted bar. `scripts/build-config.mjs` writes these
values to `dist/shell/theme.json` from `@h1bot/design-tokens` plus the opaque
`windowBackground` used as the `BrowserWindow` `backgroundColor` before the page
paints.

On `dom-ready` the shell injects CSS (from `window-chrome.ts`
`windowControlsCss`) that reserves the strip height as `padding-top` on
`.stage`, hides `.traffic`, and styles `#h1bot-titlebar-drag`; the preload adds
that drag strip. macOS uses `titleBarStyle: 'hiddenInset'` so the OS draws the
traffic lights over the page and the same injected CSS applies (fake dots
hidden, 40 px reserved). Linux keeps the frameless window with the in-page
controls (no injection, `frame: false`). The preload exposes
`h1bot.platform`, `h1bot.nativeWindowControls` (`{overlay, inset, height}`) and
the legacy `h1bot.titleBar` alias; the same shape is on
`__H1BOT_NATIVE_WINDOW_CONTROLS__` for a renderer that reads before the bridge
is ready. The open/close window motion is unchanged and works with the overlay.

The visible product name is exactly `H1bot` on every channel: `index.html`,
window title, installer, `H1bot.exe`, `H1bot.lnk` in the Start menu and on the
desktop, and the exe `FileDescription`. Channels differ only by app id and data
folder (`%APPDATA%\ai.h1bot.desktop.dev`, `.beta`, or `ai.h1bot.desktop`), set
before the single-instance lock. Existing data under
`%APPDATA%\@h1bot\desktop-app` is not migrated automatically.

`bun run icons` generates `resources/icon.png`, `icon.ico` (16–256),
`icon.icns`, `taskbar.png`, `tray.png` and `tray@2x.png` from
`assets/brand/app-icon.png` — a 1024×1024 maroon square with the brand mark
centred, composited from `assets/brand/logo-circled.png`. When the source is
missing the script exits non-zero and writes nothing. `electron-builder.config.ts`
picks up the generated `.ico`/`.icns` when present and falls back to the
checked-in placeholder otherwise; the copyright line is now
`Copyright © 2026 H1bot`. See `ACCEPTANCE.md` for the exercised build.

## Why the runtime is a child process

The vendored harness needs **Bun** (it imports `bun-pty`, Bun-only APIs and a
file-relative SDK URL). Electron's main process is **Node**. Running the harness
in-process is therefore not an option, so the shell spawns
`resources/runtime/h1bot-runtime.exe running server.js`.

It is also not a single `bun build --compile` binary. The harness adapter loads
the vendored SDK with:

```ts
import(new URL('../sdk/src/index.ts', import.meta.url))
```

A compiled Bun binary reports `file:///B:/~BUN/root/…` and cannot see files
beside itself, so that import resolves into a non-existent virtual path. The
build instead ships the Bun runtime plus real files, which keeps the documented
import-by-URL seam intact.

Cost of the child process: ~142 MB of runtime on disk, one extra process in the
tree, and an explicit shutdown protocol instead of a function call. The benefit
is that the harness runs under the runtime it was written for, and a crashed
engine can be restarted without losing the window.

## Packaged layout

`build/runtime/` is produced by `bun run build:runtime` and copied by
electron-builder to `<install>/resources/runtime`:

```
h1bot-runtime.exe            # the Bun binary, renamed
packages/
  harness-adapter/src/core/server.js   # runtime server bundle
  opencode-core/packages/sdk/src/
    index.ts                   # shim: export * from "./bundle.js"
    bundle.js                  # bundled vendored SDK
    *.wasm
node_modules/
  ws/
  bun-pty/
  @opencode/pty-win32-x64/
  @h1bot/pty/
manifest.json                  # version, builtAt, platform, arch, entry, bun
```

The SDK is bundled with `bun build --external bun-pty`, then `index.js` is
renamed to `bundle.js`, its `import"ws";` is rewritten to
`import * as ws2 from "ws";`, and an `index.ts` shim is written so the adapter's
URL-relative specifier still resolves. The external packages are copied with
`dereference: true` because the vendored isolated install links them by symlink
and Windows packaging cannot ship links without extra rights.

The renderer ships **twice**: inside `app.asar` for the window, and as
`extraResources` `dist/renderer → renderer` because the spawned sidecar cannot
read the asar. At run time the shell derives the UI directory from
`process.resourcesPath` (outside the asar) and passes it to the sidecar as
`H1BOT_RENDERER_DIR`.

`extraResources` lists `build/runtime/node_modules` explicitly: electron-builder's
default filters drop a directory with that name, which silently removes `ws` and
the PTY packages.

## Same-origin UI

The built UI is served by the sidecar on `http://127.0.0.1:<port>/`, not loaded
from `file://`. The local API guard refuses cross-origin browser calls, CORS
preflights and opaque origins, so the window and the API must share an origin.
Static files need no launch token (a browser will not put one on `<script>` or
`<link>` requests); every `/api` route still requires it.

Chromium omits `Origin` on same-origin `GET`/`HEAD` requests, while the guard
requires an `Origin` whenever `Sec-Fetch-Site` is present. The guard's rule is
intentional and covered by `packages/safety/test/local-api-guard.test.ts`, so the
shell restates the origin at the network layer for local-server URLs only
(`session.defaultSession.webRequest.onBeforeSendHeaders`). Requests to any other
host pass through unchanged.

## Build

```powershell
cd apps/desktop
bun run package:win
```

This runs, in order: `build` (shell tsc → `build-config` → renderer tsc → vite),
`build:runtime`, then electron-builder for the NSIS x64 installer. Output:
`apps/desktop/dist/installers/h1bot-0.0.0-windows-x64.exe`.

### Local `electronDist` workaround

On this machine electron-builder's Electron download repeatedly failed
(`ECONNRESET`, then `504 Gateway Time-out`), even though the Electron package was
already installed in `apps/desktop/node_modules/electron/dist`. Packaging was run
against a cleaned local copy instead:

```powershell
# a copy of node_modules/electron/dist with resources/default_app.asar removed
bunx electron-builder --win --x64 --publish never `
  --config electron-builder.config.ts `
  --config.electronDist=D:/Temp/opencode/electron-dist
```

`default_app.asar` must be removed from the copy, or electron-builder ships it in
`resources/` next to the real app. The CI path
(`.github/workflows/release-desktop.yml`) downloads Electron normally and does
not need this workaround.

## Shutdown and process lifecycle

- The sidecar prints exactly one `ready` line on stdout, then diagnostics on
  stderr. The launch token is only in the `0600` descriptor
  (`%APPDATA%\ai.h1bot.desktop.dev\local-server.json` for a dev build); log lines
  are redacted against it.
- On quit the shell writes `shutdown\n` to the child's stdin and closes the pipe,
  then kills it if it does not exit. Closing the pipe also stops the child if the
  shell dies without saying goodbye (Windows has no usable SIGTERM for child
  processes).
- An unexpected exit is restarted with backoff; recovery stops and the shell
  shows the error screen when the attempts are exhausted.
- A descriptor left by a dead pid is detected (`process.kill(pid, 0)`) and
  removed before spawn, so a new launch cannot adopt a server that is not there.
  This was observed during acceptance: `[h1bot] removed a stale descriptor from
  pid …`.

### Windows PowerShell stdin note

The desktop credential store shells out to `powershell -Command -` with the whole
script on stdin. Windows PowerShell 5.1 drops a large single write: the helper
exits `0` with empty stdout and every secret read fails with `secret_store_failed`.
`desktop-runner.ts` writes the same script one line at a time, which is
byte-identical for the script and makes the store work. The fallback for
non-PowerShell commands remains `nodeCommandRunner`. This is recorded upstream in
`docs/CONTRACT-REQUESTS.md`.

## Version and signing

- Version stays `0.0.0` until the release owner bumps
  `apps/desktop/package.json`; the update comparison is a no-op at `0.0.0`.
- This local build is **unsigned** (no `WINDOWS_CERTIFICATE` in the
  environment). The acceptance run used `dev`, where update signature
  verification is off by design. Beta/prod builds require a real certificate;
  see `apps/desktop/RELEASE.md`.
- `H1BOT_CHANNEL` defaults to `dev`, so a local artifact uses the dev app id
  (`ai.h1bot.desktop.dev`) and dev data folder and cannot masquerade as a
  production build. Its visible name is still `H1bot`.

## Known limitations

- Steps 4–6 of the journey (sign in, pair, create bot / run task) were not
  exercised: the control plane is unconfigured and the renderer's sign-in is a
  staged animation rather than a real control-plane round trip. See
  `ACCEPTANCE.md`.
- macOS packaging, notarization and the `h1bot://` round trip remain
  unimplemented-verified exactly as described in `apps/desktop/RELEASE.md`.
- The runtime bundle is 141.6 MB and the installer is 162.5 MB; most of that is
  the Bun binary plus the vendored SDK.
