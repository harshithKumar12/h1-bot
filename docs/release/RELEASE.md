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
