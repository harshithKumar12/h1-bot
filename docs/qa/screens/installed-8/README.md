# S10 Run 8 — installed evidence

Tested `main` **3b5185395113f32952591e23ca7c987752533d2f**, 17 Nov 2026.
Read the [acceptance report](../../../release/ACCEPTANCE.md#run-8--2026-11-17)
before interpreting a screenshot as a pass.

**Overall: FAILED / BLOCKED — not release-ready.** The CI installer is
provenanced and installs, but every live application result below comes from a
**separate localhost-URL ON rebuild of the same commit**, not from the CI binary.
Model-error handling now fails closed: 401/402/403/429/503/empty/malformed and a
hung endpoint all reached `failed` with zero tools, did not reach Done, and added
no memory. The hung-endpoint row is nonetheless **FAIL** on its own assertion: the
terminal error was `model_endpoint_transport` ("could not be reached"), not a
timeout-specific reason. The actual installed-UI memory export is still **FAIL** (Chromium
`canceled`, **0 of 3,410 bytes**, zero files). Checkpoint recovery and one clean
approval decision pass; rejection leaves the failed task with a second open
approval and more work after `failed`. Browser ON, genuine voice, the genuine
renderer-OFF installer, global memory OFF and a fresh-device pairing remain
**BLOCKED**. The shared `device.token` fingerprint changed during the run, so
credential preservation is **FAIL** (G6 abandoned). This directory is public
evidence only; private state, credentials and original captures stay outside the
PR.

Q8, D11, FB7, FB8 and FB10 remain **unticked**.

## Machine-readable evidence

| File | What it proves / does not prove |
|---|---|
| [artifacts.json](artifacts.json) | Independently remeasured CI and localhost ON installers, hashes, signatures and install outcomes. They are different binaries; neither is signed |
| [ci-run.json](ci-run.json), [ci-download-manifest.json](ci-download-manifest.json), [ci-SHA256SUMS.txt](ci-SHA256SUMS.txt) | CI run [44023292040](https://github.com/harshithKumar12/h1-bot/actions/runs/44023292040) succeeded on the tested commit; macOS/windows/publish jobs succeeded; publish skipped the tagged-release attach and download-host mirror. The measured Windows installer size/hash match the manifest and checksums |
| [build-launch-configuration.json](build-launch-configuration.json) | Exact build and launch differences. The CI build is `channel=dev`, `https://api.h1bot.app`, transcription unset. The tested ON build bakes `127.0.0.1:8787`/`:5174` and `VITE_H1BOT_TRANSCRIPTION=1`; launch used `H1BOT_CHANNEL=prod` only to select the disposable profile |
| [build-local-on.txt](build-local-on.txt), [build-local-on-command.txt](build-local-on-command.txt) | Successful localhost ON packaging (exit 0) |
| [build-local-off-attempt-1.txt](build-local-off-attempt-1.txt), [build-local-off-attempt-2.txt](build-local-off-attempt-2.txt), [build-local-off-command.txt](build-local-off-command.txt) | Both renderer-OFF packaging attempts exited 1 with `read ECONNRESET`. **No OFF installer exists**; stale `dist` output was not installed or counted |
| [00-ci-installer-launch.png](00-ci-installer-launch.png) | The CI installer launched after `/S` exit 0. Provenance/launch only; live checks did not use this binary |
| [capabilities-on.json](capabilities-on.json), [22-capabilities-on.png](22-capabilities-on.png) | Installed ON capabilities: Browser tab says control is off, GET status is `200 {enabled:false,session:null}`, open is `404 browser_disabled`; transcription status is `404 unknown_route`; real `getUserMedia({audio:true})` is `NotAllowedError: Permission denied`; zero recording controls |
| [memory-controls.json](memory-controls.json) | Per-bot opt-out: both model requests had `hasMemoryBlock:false`, **4 → 4** entries, task `done`. Opt-in restored: both requests `hasMemoryBlock:true`, **4 → 6** (+1 workflow, +1 summary), all four originals retained. Recorded as PASS; global OFF recorded as BLOCKED |
| [memory-ui-export-attempt.json](memory-ui-export-attempt.json), [21-memory-export-ui-result.png](21-memory-export-ui-result.png) | Actual installed Memory tab Export. API 200, expected 3,410 bytes; Chromium reports `canceled` with `receivedBytes:0` and **zero files**. UI copy saying "Memory exported." is not a downloaded file |
| [memory-api-export.json](memory-api-export.json) | API baseline only (four entries). **Not** substituted for the failed UI download |
| [memory-opt-in.json](memory-opt-in.json) | Separate initial empty/opt-in probe; not a generation or global-OFF pass |
| [journey-checkpoint.json](journey-checkpoint.json) | Checkpoint task `task_fbdecca7-14ac-4237-be76-e230ab37259e`: approved append ran once, marker exactly `x`, kill/relaunch PID 4132 → 1688, 2/2 todos done, no repeated completed step, no phantom badge. Automatic stale-process recovery; explicit Resume was not exercised here |
| [journey-pending.json](journey-pending.json) | Clean pending decision `task_65ce5240-746c-4967-b41d-010032e56073`: one open approval at decision, 13/13 assertions, click 14:37:12.059Z → resolve 14:37:12.124Z, marker exactly `x`, 2 model requests, no open approval |
| [journey-deny.json](journey-deny.json), [journey-deny-after-expiry.json](journey-deny-after-expiry.json) | **FAIL.** Rejection `task_1894a40d-7619-46d5-81de-98560142e545` is recorded and nothing was written, but after `failed` the loop issued another `step.start`/`tool.call`/`approval.request`, leaving `apr_1f8f8167-19fd-4b64-9b26-1e9b3ab1afcb` open while the conversation hides it. A post-expiry read-only probe found it filtered from the global open list but still `outcome:null` / `expired:false` in the task-scoped row, with no `approval.expired` event; this is not durable settlement |
| [preservation-final.json](preservation-final.json), [preservation-interim.json](preservation-interim.json) | Final (15:42:59.836Z) and interim read-only original profile comparisons. Settings, six tasks, three bots, all eight memory rows and historical `xx` markers are unchanged; the shared `device.token` fingerprint differs → **FAIL**, G6 abandoned |
| [secrecy-run8.json](secrecy-run8.json) | PASS: exact, encoded and UTF-16 secret forms plus key/JWT/header patterns scanned across **107** evidence/doc files, OCR of all **46** screenshots and **32** read-only API payloads; zero matches, positive/negative controls passed. No secret value or OCR text is published |
| [journey-bot-ui.json](journey-bot-ui.json), [journey-settings-ui.json](journey-settings-ui.json), [30-settings-write-only-key.png](30-settings-write-only-key.png), [31-journey-bot-created-ui.png](31-journey-bot-created-ui.png) | Settings and New bot were driven through the real installed UI; the saved key is write-only (`hasKey:true`, empty replacement field, disabled while reading) |
| [model-ok-tool.json](model-ok-tool.json), [model-429-then-ok.json](model-429-then-ok.json) | Successful controls: one executed tool each, `done`, newest memory 0→2 and 2→4 |
| [model-401-always.json](model-401-always.json), [model-402-always.json](model-402-always.json), [model-403-always.json](model-403-always.json), [model-429-always.json](model-429-always.json), [model-503-always.json](model-503-always.json), [model-empty.json](model-empty.json), [model-malformed.json](model-malformed.json) | Failure controls PASS: terminal `failed`, no Done event, zero tool calls/results, no marker, memory unchanged, stable error codes and retry policy (429/503: 3 requests / 2 retries; empty/malformed: 2 / 1; 401/402/403: 1 / 0) |
| [model-timeout.json](model-timeout.json), [model-timeout.png](model-timeout.png) | **FAIL (safe but misclassified).** The scripted endpoint held the response open; each attempt was aborted after ~5 min, 3 requests / 2 retries, zero tools, no marker, `failed`, memory **6 → 6**. The terminal error was `model_endpoint_transport` "could not be reached", not a timeout-specific reason, so the row fails its own assertion |
| [journey-pending-restart.json](journey-pending-restart.json), [35-pending-after-relaunch.png](35-pending-after-relaunch.png), [35-pending-paused-after-restart.png](35-pending-paused-after-restart.png) | Observation only: after a full app restart the approvals endpoint returned no rows, the task was parked, and the conversation offered **Resume task**. Resume issued a fresh approval that ran the append once; attribution of that decision to a specific pointer click is unproven, so it is **not** acceptance evidence |
| [pending-endpoint-outage.json](pending-endpoint-outage.json) | Infrastructure failure: the QA model endpoint on `:20200` was not listening, so one attempt failed as `model_endpoint_transport` with zero requests/tools. Retained, never counted |
| [qa-ui-button-activation.json](qa-ui-button-activation.json) | QA driver control only: a forced pointer click did not change the selected conversation, while keyboard activation did. Not a product pass; later acceptance work used pointer clicks with a visible window |
| [probe-export-driver-timeout.json](probe-export-driver-timeout.json) | QA driver timeout (exit 143) with no terminal receipt. No file is claimed from it |
| [journey-create-cdp-unavailable.json](journey-create-cdp-unavailable.json) | Driver failure before any bot/task action; no state created |

## Failed and superseded driver attempts

These are preserved so the record is auditable. None is a product pass, and none
is used to replace a failed outcome:

- [journey-checkpoint-failure-1.json](journey-checkpoint-failure-1.json), [journey-checkpoint-failure-2.json](journey-checkpoint-failure-2.json), [checkpoint-finalizer-driver-failure-1.json](checkpoint-finalizer-driver-failure-1.json), [checkpoint-finalizer-driver-failure-1794910434094.json](checkpoint-finalizer-driver-failure-1794910434094.json), [checkpoint-finalizer-driver-failure-1794910752390.json](checkpoint-finalizer-driver-failure-1794910752390.json), [checkpoint-finalizer-driver-failure-latest.json](checkpoint-finalizer-driver-failure-latest.json), [failure-journey-checkpoint-1.png](failure-journey-checkpoint-1.png), [failure-journey-checkpoint-2.png](failure-journey-checkpoint-2.png)
- [journey-pending-failure-3.json](journey-pending-failure-3.json), [journey-pending-failure-5.json](journey-pending-failure-5.json), [journey-pending-failure-7.json](journey-pending-failure-7.json), [journey-pending-failure-9.json](journey-pending-failure-9.json), [journey-pending-probe-failure-11.json](journey-pending-probe-failure-11.json), [journey-pending-clean-failure-13.json](journey-pending-clean-failure-13.json), [journey-pending-clean-failure-14.json](journey-pending-clean-failure-14.json), [journey-pending-clean-failure-15.json](journey-pending-clean-failure-15.json), [journey-pending-clean-failure-16.json](journey-pending-clean-failure-16.json), [journey-pending-finalizer-failure-1794924172538.json](journey-pending-finalizer-failure-1794924172538.json), [journey-pending-finalizer-failure-1794924589895.json](journey-pending-finalizer-failure-1794924589895.json)
- Screens: [failure-journey-pending-3.png](failure-journey-pending-3.png), [failure-journey-pending-5.png](failure-journey-pending-5.png), [failure-journey-pending-7.png](failure-journey-pending-7.png), [failure-journey-pending-9.png](failure-journey-pending-9.png), [failure-pending-probe-11.png](failure-pending-probe-11.png), [failure-pending-clean-13.png](failure-pending-clean-13.png), [failure-pending-clean-14.png](failure-pending-clean-14.png), [failure-pending-clean-15.png](failure-pending-clean-15.png), [failure-pending-clean-16.png](failure-pending-clean-16.png)

The failures include a 30 s locator timeout while the real approval card was
rendering, a minimised-window state where Chromium drops input, `execFileSync is
not defined`, an Enter keypress that resolved a pending approval during the
restart probe, and one attempt that was already contaminated. That contaminated
attempt is recorded in the acceptance narrative, not counted. The clean
`journey-pending.json` run above supersedes the attempts, with a visible window
and pointer-only Approve.

## Screenshot duplicates and limits

Some captures are byte-identical copies of one frame saved under two names:
`02-web-account.png` = `02b-web-signin.png`, `04-before-deeplink.png` =
`05-deeplink-direct-workspace.png`, `06-settings-fake-endpoint.png` =
`10-bot-created.png`, `34-checkpoint-after-relaunch.png` =
`failure-journey-checkpoint-2.png`, `37-checkpoint-terminal-settled.png` =
`failure-journey-pending-3.png`, and `failure-pending-clean-13.png` =
`failure-pending-clean-14.png`. They are retained as captured but **do not**
prove two distinct states. The machine-readable receipts (especially
`journey-bot-ui.json` and `31-journey-bot-created-ui.png`) are the authoritative
bot-creation and settings evidence. The pairs are listed here so no duplicate is
read as an independent second check.

## What remains unproven

- **Credential preservation:** the shared device token changed; a fingerprint-only
  backup cannot restore it and no credential was overwritten to hide the failure.
- **Fresh-device pairing:** cannot be exercised without replacing the shared OS
  credentials, which is outside the authorised scope for this run.
- **Browser ON:** sessions, navigation, live frames, human takeover/409, hand-back,
  per-bot isolation and quit cleanup never became reachable.
- **Voice:** no supported packaged transcription activation and no real microphone
  permission, so no genuine microphone → transcription → unsent draft path exists in
  this build. No scripted audio is substituted.
- **Genuine renderer-OFF installed UI:** the two packaging failures produced no
  OFF installer.
- **Global memory OFF:** no supported packaged control; per-bot opt-out is a
  separate requirement. `packages/runtime-server/src/app.ts:321` defaults packaged
  features to `{ memory: true }`.
- **Approval expiry:** only the 30-minute `expiresAt` and one `approval.expired`
  event were observed. The rejection run left an open approval unexpired at the
  time of capture; its expiry was not used as a pass.
- **D2 settlement:** covered only by the observed checkpoint/pending runs above;
  it is not claimed beyond them.
- **macOS:** not installed or exercised on this Windows host.
