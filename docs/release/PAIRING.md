# Device pairing protocol

Status: implemented in this branch (`l7-pairing`). Owner: L7. Related contract
request: ["Device credential on `POST /device/pair`"](../CONTRACT-REQUESTS.md).

This document is the source of truth for how a browser session authorizes a
computer. The website **never** redeems a pairing code; the desktop app does.

## 1. Actors

| Actor | Talks to | Holds |
| --- | --- | --- |
| Website (`apps/web`) | control plane API | the user's **session** tokens |
| Desktop shell (`apps/desktop/src/shell`) | its own loopback runtime | the deep link it received |
| Local runtime (`packages/runtime-server`) | control plane API | the **device credential** (credential store) and a copy in memory |
| Control plane (`apps/api`) | Postgres / memory store | pairing-code hash, device rows, entitlements |

The desktop renderer never sees a credential. The shell passes the code to the
loopback runtime, and the runtime keeps the credential inside the OS credential
store (`SecretsPort`, key `device.token`). It is never written to a file, an
environment variable, a log line, a diagnostic bundle or the renderer.

## 2. Flow

1. **Signed-in user opens `/device` on the website.** The page calls
   `POST /devices/pairing-codes` with the session bearer token.
2. **Control plane mints a one-time code.** Response: `PairingCode { code,
   expiresAt }`. The code is 10 characters from a 30-character alphabet
   (`ABCDEFGHJKMNPQRSTVWXYZ23456789`, ~49 bits). Only an HMAC-SHA256 hash of the
   normalised code is stored. Minting invalidates every older unused code for
   that account.
3. **Website hands the code to the app.** It opens
   `h1bot://pair?code=<CODE>` (an optional opaque `state` may be included). The
   page shows the same code as text so the user can copy it if the scheme
   handler is missing. The website does **not** call `POST /device/pair`.
4. **The OS launches or focuses the app.** The shell parses the URL with
   `parseDeepLink`, accepts only the `h1bot:` scheme, host `pair`, exactly one
   `code` query parameter (4–64 `[A-Z0-9]` after normalisation), at most one
   bounded `state`, no credentials and no port. Anything else is ignored.
5. **The shell redeems locally.** It posts `{ code, deviceName, platform }` to
   its own loopback runtime at `POST /api/pairing/redeem` using the per-launch
   token. The request never leaves the machine until the runtime calls the
   control plane.
6. **Runtime exchanges the code for a device credential.** It calls the control
   plane `POST /device/pair` **without a bearer token**: the one-time code is
   the proof. The body is `PairRequest { code, deviceName, platform? }`.
7. **Control plane consumes the code exactly once.** In one transaction it:
   - atomically marks the matching unused, unexpired code row as used
     (conditional update; two racing redemptions cannot both succeed),
   - loads the entitlement and enforces the plan's device limit,
   - rejects a duplicate active device name,
   - inserts the device row,
   - signs a device credential,
   - returns `Device` plus `credential` and `credentialExpiresAt`.
8. **Runtime stores the credential.** `SecretsPort.set('device.token', credential)`.
   The runtime then builds a `ControlPlaneClient` from the configured API base
   URL and that credential, and refreshes `GET /entitlement` with
   `Authorization: Bearer <credential>`.
9. **The app shows the real state.** `GET /api/pairing/status` reports
   `paired`, `offline`, `revoked` or `unpaired` from the credential and the last
   entitlement probe. The website is not involved after step 3.

## 3. Code lifecycle

| Property | Value |
| --- | --- |
| Alphabet | `ABCDEFGHJKMNPQRSTVWXYZ23456789` (no `I`, `L`, `O`, `U`, `0`, `1`) |
| Length | 10 characters (~49 bits) |
| TTL | 10 minutes by default (`H1BOT_PAIRING_CODE_TTL_SECONDS`) |
| Storage | HMAC-SHA256 hash only (`H1BOT_PAIRING_SECRET`) |
| Single use | `UPDATE … WHERE used_at IS NULL AND expires_at > now` |
| Superseding | minting a new code marks older unused codes as used |
| Failure shape | missing, wrong, expired, reused and wrong-account all return the same `400 pairing_code_invalid` |
| Rate limit | 5 mints / 10 min / account; 10 failed redemptions / min / IP |

A code is bound to one account. If a request *also* carries a valid bearer
(session or device) for a different account, the redemption is rejected with
the same generic error and the transaction rolls back, so the code is not
burned. A valid bearer for the same account is accepted for backward
compatibility; it is not required.

## 4. Device credential lifecycle

The credential is a stateless HMAC-SHA256 token issued by the control plane:

```
base64url(payload) "." base64url(HMAC-SHA256(secret, base64url(payload)))

payload = { v: 1, typ: "device", sub: <accountId>, did: <deviceId>,
            iat: <epoch ms>, exp: <epoch ms> }
```

| Property | Value |
| --- | --- |
| TTL | 30 days by default (`H1BOT_DEVICE_TOKEN_TTL_SECONDS`) |
| Transport | `Authorization: Bearer <credential>` |
| Storage | Windows Credential Manager / macOS Keychain via `SecretsPort` |
| Revocation | every request looks up the device row; `revoked_at` or a missing row means `401` |
| Scope | `GET /account`, `GET /device`, `GET /entitlement`; never logout, profile edits, code minting or billing |
| Rotation | re-pair the computer (the old row can be revoked first) |

Because the device row is checked on every request, revoking a computer takes
effect on its next call, even though the token itself is stateless. The runtime
deletes its stored credential when the control plane answers `401`, so a revoked
device cannot keep using a cached plan indefinitely.

## 5. PKCE

The frozen contract has no PKCE parameters on `PairRequest`/`PairingCode`, and
no authorization-code/verifier exchange. We therefore do **not** claim PKCE
support. The compensating controls are:

- the deep link carries only a short-lived, single-use, account-bound code;
- no session token or refresh token ever crosses the custom scheme;
- the code is bound to the account that minted it;
- failed redemptions are rate-limited per IP;
- the app redeems from its own loopback process, so a hostile web page cannot
  read the resulting credential.

If the contract later adds `code_challenge`/`code_verifier`, the website should
generate the verifier, send its challenge when minting, and the runtime should
send the verifier when redeeming. This is filed as a future request, not
implemented here.

## 6. Failure behaviour

| Situation | Runtime state | User-visible behaviour |
| --- | --- | --- |
| No credential | `unpaired` | Sign-in/pairing screen; "not connected" |
| Credential valid, entitlement reachable | `paired` | Plan, devices and account shown |
| Credential valid, control plane unreachable | `offline` | "Not connected" / reconnect banner with retry; cached plan keeps history readable until the offline grace ends |
| Credential rejected (`401`) | `revoked` | Credential deleted; "not connected"; re-pair needed |
| Real expired entitlement | `paired` + expired entitlement | "Plan ended"; history stays readable, new work blocked |

An unreachable control plane must never be reported as "Plan ended". The bridge
maps a missing entitlement to a neutral free/active placeholder and relies on
`connectivity.online === false` for the offline banner; only a real
`status: "expired"` entitlement (or `isEntitlementExpired`) produces the
plan-ended copy.

## 7. Audit of the pre-change code (S1, S2, S3, S7, S9)

| Area | Before | Verdict | Fixed in |
| --- | --- | --- | --- |
| S1 web, `DevicePage` with `#/device/:code` | Redeemed the code itself with `api.pairDevice` | **Violation**: the website must never redeem | `apps/web/src/pages/DevicePage.tsx` now mints, shows and opens the deep link only |
| S1 web, `/device` | Minted a code but asked the user to type it into the app | Incomplete hand-off | Page now offers/opens `h1bot://pair?code=…` and states the app completes pairing |
| S2 API, `POST /device/pair` | Required a session bearer | Blocks the app, which has no session | Optional auth; the code is the proof; wrong account is a generic failure |
| S2 API, pair response | Returned `Device` with no credential | Blocks device authentication | Additive `credential`/`credentialExpiresAt` (contract request filed) |
| S2 API, device auth | None | `GET /account`, `/device`, `/entitlement` were session-only | Device bearer accepted on those three reads; row lookup enforces revocation |
| S3 renderer, pairing status | Timer-driven mock ("finishPairing") | Not real state | Renderer is out of this branch's scope; the runtime now exposes real status and the shell redeems. UI wiring is recorded in `docs/PROGRESS.md` |
| S3 renderer, "Plan ended" | Could be reached from a fabricated expired entitlement | **Violation**: offline looked like plan end | Bridge no longer fabricates `status: "expired"` |
| S7 runtime, control-plane client | Built only from `H1BOT_CONTROL_PLANE_URL` + `H1BOT_CONTROL_PLANE_TOKEN` | Env-based credential, no pairing redemption | Base URL comes from the shell's build config; the bearer is the stored `device.token`; `H1BOT_CONTROL_PLANE_TOKEN` is no longer read |
| S7 runtime, pairing routes | Only `POST /api/pairing-code` (mint from desktop) | No redeem, no status | Added `GET /api/pairing/status`, `POST /api/pairing/redeem`, `POST /api/pairing/retry` |
| S7 runtime, persistent settings | None | Endpoint/model/permissions only in renderer storage | `GET/PATCH /api/settings` backed by the SQLite `settings` table |
| S9 shell, deep link | Parsed and forwarded to the renderer, nothing redeemed | **Violation**: the app never completed pairing | Main process redeems the code through the local runtime (`src/shell/pairing.ts`) |
| S9 shell, runtime server | Supervised sidecar already existed | Correct, but the renderer had no pairing route to call | Reused as-is: the shell now also drives redemption and reports the outcome to the renderer |

### 7.1 Sidecar and configuration on the current base

The packaged app runs the runtime as a supervised child process
(`apps/desktop/src/shell/runtime-server.ts` → `<install>/resources/runtime/h1bot-runtime.exe`
with `server.js` beside it, built by `scripts/build-runtime.mjs`; entry
`packages/runtime-server/src/desktop-entry.ts`). This branch does not replace
that supervisor: it adds `POST /api/pairing/redeem`, `GET /api/pairing/status`,
`POST /api/pairing/retry` and `GET/PATCH /api/settings` to the server the
supervisor already starts, and calls `/api/pairing/redeem` from the main
process when a `h1bot://pair` link arrives.

The control-plane URL is not an environment variable the user can set on the
installed app. `scripts/build-config.mjs` bakes `H1BOT_CONTROL_PLANE_URL` (or
the production default) into `dist/shell/build-config.json`, the shell passes it
to the sidecar as `H1BOT_CONTROL_PLANE_URL`, and `loadServerConfig` falls back to
`H1BOT_API_BASE_URL` (dev/beta only) and then `https://api.h1bot.app`. A user's
saved `endpoint` in settings takes precedence over all three.

The credential store is reached through the sidecar's command runner
(`packages/runtime-server/src/desktop-runner.ts`), which feeds the PowerShell
helper script to stdin one line at a time: Windows PowerShell 5.1 silently drops
a large single stdin write, which is why a direct `-Command -` call exits 0 with
empty stdout.

Not fixed here (outside the allowed directories, tracked in
`docs/PROGRESS.md`): the S3 renderer's mock pairing screen and the exact
"Not connected" rendering. The runtime/bridge state and retry route are real;
the renderer still needs a follow-up to consume `/api/pairing/status`.

## 8. Non-goals

- No session token, refresh token or model API key ever travels over
  `h1bot://`. Only the single-use pairing code does.
- The credential is not a JWT for third parties; it is accepted only by the
  H1BOT control plane.
- Pairing does not start, resume or approve any work. It only authorizes a
  computer to read the account and entitlement.
