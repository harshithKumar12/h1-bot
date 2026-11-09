# Step 06 — packaged local API on a fresh launch (2026-11-09)

App relaunched from the installed copy after the L4 changes were packaged.
Every request below used the launch token from
`%APPDATA%\ai.h1bot.desktop.dev\local-server.json`, which the shell writes for
the renderer. The renderer is the only intended consumer; the same endpoints
answered identically when called directly.

- App: `D:\Temp\h1bot-accept3\H1bot.exe` (installed from
  `h1bot-0.0.0-windows-x64.exe`, SHA-256 `09D17A8EFAE972407DD9FAF8F01CD30D9E881D62C224178076926C0106D4B241`)
- Window title: `H1bot` (pid 1196)
- Local server: `http://127.0.0.1:57240` (pid 19364), db
  `C:\Users\kotes\AppData\Roaming\ai.h1bot.desktop.dev\h1bot.db`

## GET /api/bootstrap → 200

```json
{"server":{"version":"0.0.0","pid":19364,"port":57240,"host":"127.0.0.1","startedAt":1794226707597,"uptimeMs":79634,"dbPath":"C:\\Users\\kotes\\AppData\\Roaming\\ai.h1bot.desktop.dev\\h1bot.db"},"account":{"email":"","name":"","initials":"?","computers":0},"entitlement":null,"plan":{"accountId":null,"entitlement":null,"account":null,"devices":0,"fetchedAt":null,"online":false,"stale":true,"error":{"code":"control_plane_unconfigured","message":"This computer is not connected to an account yet."}},"connectivity":{"online":false,"leaseExpiresAt":null},"links":{"website":"https://h1bot.app","pricing":"https://h1bot.app/pricing","download":"https://h1bot.app/download","account":"https://h1bot.app/account","computers":"https://h1bot.app/account/computers","pairing":"https://h1bot.app/device"},"bots":[],"tasks":[],"events":{},"approvals":[],"recovery":{"reclaimed":[],"resumable":[],"waitingApproval":[]}}
```

Confirms the packaged runtime serves real data (no mock fallback), has no
signed-in account, and reports the control plane as unconfigured — exactly the
state expected with `api.h1bot.app` unreachable.

## POST /api/pairing-code → 409 Conflict

Body: `{"deviceName":"acceptance-test"}`. The runtime refuses to mint a pairing
code because it has no control-plane token to authenticate with
(`packages/runtime-server/src/server.ts`: `controlPlane === null` → 409
`control_plane_unconfigured`). Response body could not be captured through
PowerShell's error stream, but the status is the contract's "not paired yet".

## POST /api/bots → 403 Forbidden

Body: `{"name":"acceptance-bot"}`. Bot creation requires a paired device /
signed-in account; the runtime correctly refuses while the control plane is
unconfigured.

## GET /api/health → 200

```json
{"ok":true,"version":"0.0.0","pid":19364,"port":57240,"host":"127.0.0.1","startedAt":1794226707597,"uptimeMs":97238,"dbPath":"C:\\Users\\kotes\\AppData\\Roaming\\ai.h1bot.desktop.dev\\h1bot.db","lock":{"locked":true,"stale":false,"record":{"pid":19364,"host":"LAPTOP-BPHDFPIV","startedAt":1794226707612,"heartbeatAt":1794226804008,"expiresAt":1794226819008,"version":"0.0.0","port":57240}}}
```

Instance lock is held and heart-beating.

## Preload surface (CDP, port 9333)

```json
{"title":"H1bot","href":"http://127.0.0.1:57240/","platform":"win32","nativeWindowControls":{"overlay":true,"inset":false,"height":40},"globalControls":{"windowControls":{"overlay":true,"inset":false,"height":40}},"dragStrip":true,"stagePaddingTop":"40px","traffic":"none","localServer":true,"packaged":true}
```

- `localServer=true` + `packaged=true` → renderer is wired to the real local
  server, not the mock workspace.
- `nativeWindowControls={overlay:true,inset:false,height:40}` → Windows keeps
  the native caption buttons in a transparent overlay.
- `stagePaddingTop=40px`, `traffic=none`, `dragStrip=true` → the injected CSS
  reserved the strip and removed the fake mac dots.

## Conclusion

The packaged app's journey is blocked **only** by the missing control plane
(`api.h1bot.app` does not resolve and no `H1BOT_CONTROL_PLANE_TOKEN` is
provisioned). Sign-in, pairing, bot creation and a real task run therefore
cannot be exercised from this machine — those steps are recorded as blocked in
`ACCEPTANCE.md`, not as passing.
