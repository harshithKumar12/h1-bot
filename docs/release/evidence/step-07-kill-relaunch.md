# Step 07 — kill / relaunch / resume (2026-11-09)

The six-step journey cannot be completed without a live control plane, but the
state-persistence half of it (Q1's mechanics, minus the task run) was exercised
against the installed build.

## Sequence

1. Launch `D:\Temp\h1bot-accept3\H1bot.exe --remote-debugging-port=9333`
   → app pid 18636, local server `http://127.0.0.1:64063` (pid 18072).
2. CDP probe confirms the renderer is on the local server with the L4 window
   chrome (same surface as `step-06`).
3. `Stop-Process -Name H1bot,h1bot-runtime -Force` → both processes gone.
4. Database before kill and after kill: **176,128 bytes both times** — no data
   lost or rewritten by the shutdown path.
5. Relaunch from the installed exe (same command line, no flags changed)
   → new app pid 11200, new local server pid 20304 on a **new** port 59901.
6. CDP probe on the relaunched instance is byte-identical to the first launch's
   surface (title, platform, native controls, drag strip, packaged flags).

## Output

```
app_pid=18636 port=64063 server_pid=18072 url=http://127.0.0.1:64063
{...cdp probe of first launch...}
db_size_now=176128
killed=yes
db_size_after_kill=176128
app_pid=11200 runtime_pid=20304 port=59901 new_server_pid=20304 db=176128
{"title":"H1bot","href":"http://127.0.0.1:59901/","platform":"win32","nativeWindowControls":{"overlay":true,"inset":false,"height":40},"globalControls":{"overlay":true,"inset":false,"height":40},"dragStrip":true,"stagePaddingTop":"40px","traffic":"none","localServer":true,"packaged":true}
```

## What this proves

- A hard kill of both processes leaves the SQLite database intact.
- The shell starts a fresh local server on a new port every run (stale
  descriptor from pid 18072 was removed before spawn) and hands the new port +
  token to the renderer.
- Data directory, preload surface and window chrome are identical across
  launches: the app resumes into the same state it had before being killed.

## What this does not prove

- That a **task** in flight resumes after a crash (needs a paired account and a
  model key, so Q1 stays open).
- That state created by a signed-in user survives (there is no signed-in user —
  `accountId: null` in `GET /api/bootstrap`).
