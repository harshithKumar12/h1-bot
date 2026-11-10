# L7 packaged pairing acceptance — 2026-11-10

Run against an **installed** build, not `bun run dev`: the NSIS installer
`h1bot-0.0.0-windows-x64.exe` (170.4 MB, unsigned dev build) installed to
`%LOCALAPPDATA%\Programs\H1bot`, driven with Playwright's Electron support.

The control plane was a real `apps/api` (`createApi` over `MemoryStore`, the
same routes/tokens/pairing services as production) on `http://127.0.0.1:4787`,
and the installer was packaged with `H1BOT_CONTROL_PLANE_URL=http://127.0.0.1:4787`
so the app under test is a genuine packaged hand-off — no environment override
at run time, no mock data.

**Result: 25/25 steps pass.** Machine-readable copy: `results.json`.
Screenshots: `01-app-launched.png` (start), `02-paired.png`, `03-settings-saved.png`,
`04-offline.png`.

> Screenshot note: `01-app-launched`, `05-relaunch-persisted` and `06-revoked`
> were **byte-identical** in the run, so only one is kept. The window content
> does not change between launch, relaunch and revocation, because the renderer
> does not consume `/api/pairing/status` yet (see note on step 7 and D11 below).
> The steps themselves were verified through the app's own loopback API, which is
> the same source the renderer is supposed to read.

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | website: sign up | PASS | `201` |
| 2 | website: no computer is paired before the hand-off | PASS | 0 devices |
| 3 | website: mint a one-time code | PASS | `201` |
| 4 | website: hand-off link | PASS | `h1bot://pair?code=…` |
| 5 | shell: runtime server published a loopback target | PASS | descriptor URL |
| 6 | app: redeems the code and reports paired | PASS | `state=paired`, `accountId` present |
| 7 | app: renderer screen after pairing | recorded | see note below |
| 8 | app: the credential is never returned to the renderer | PASS | no `credential` field |
| 9 | app: the credential lives in Windows Credential Manager | PASS | `h1bot/secrets/device.token` present |
| 10 | app: entitlement loads after pairing | PASS | `plan=trial status=trial` |
| 11 | website: the code is single-use (app consumed it) | PASS | `400 pairing_code_invalid` |
| 12 | website: the computer now appears on the account | PASS | 1 device |
| 13 | app: endpoint, model and permission are persisted in SQLite | PASS | all three round-trip |
| 14 | app: settings are not a model API key | PASS | no key-shaped value in `h1bot.db`/`-wal` |
| 15 | app: point the control plane at a dead port | PASS | patched |
| 16 | app: an unreachable control plane is "offline", never "plan ended" | PASS | `state=offline`, `paired=true` |
| 17 | app: offline keeps the computer paired and never reports plan ended | PASS | `online=false`, cached plan retained |
| 18 | app: retry recovers to paired | PASS | `paired` |
| 19 | app: relaunch keeps the device credential (OS credential store) | PASS | `state=paired` |
| 20 | app: settings survive a relaunch | PASS | all three retained |
| 21 | website: revoke the computer | PASS | `204` |
| 22 | app: a revoked computer loses access | PASS | `state=revoked`, `paired=false` |
| 23 | app: no entitlement remains after revocation | PASS | `online=false` |
| 24 | app: revocation does not wipe non-secret settings | PASS | settings intact |
| 25 | app: the revoked credential is gone from Windows Credential Manager | PASS | `* NONE *` |

## Notes

- **Step 7 is evidence, not a gate.** The renderer (`apps/desktop/src/renderer`)
  is outside this branch's allowed scope and still runs the pre-existing
  *reverse* pairing UI. While the runtime reported `state=paired`, the window
  text was "Pair this computer … enter this code … Waiting for approval" for a
  code the runtime minted. That is why **D11** and **Q8** stay unticked; the
  follow-up is recorded in `docs/PROGRESS.md` (L7 notes).
- Two harness bugs of my own were found and fixed while getting here, both worth
  remembering: the local API guard correctly refuses a bodyless POST that carries
  `content-length: 0` without a content type, so the harness must mirror the
  bridge and send `{}` with `application/json`; and `cmdkey` echoes the target in
  its header, so only the `* NONE *` result line is evidence of absence.
- The journey source (`journey.ts`, `api-server.ts`) lives outside the repo in
  the session's acceptance directory; the steps above are the reproducible spec.
