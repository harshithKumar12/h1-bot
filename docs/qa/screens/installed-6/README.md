# S10 Run 7 — installed evidence

Tested `main` **53434debd77345fc1a66536616dae38a88728203**, 16 Nov 2026.
This directory keeps its existing **`installed-6`** name; the report is **Run 7**.
Read the [acceptance report](../../../release/ACCEPTANCE.md#run-7--2026-11-16)
before interpreting a screenshot as a pass.

**Overall: FAILED / BLOCKED.** The saved model's HTTP 429 became Done with zero
tool execution and generated a bogus summary/workflow. The controlled approval,
crash/resume/exactly-once and D2 journey remain **BLOCKED**. Fixture memory
management and genuine browser-OFF are only limited subcheck passes; they do not
certify successful learning, browser-ON or voice. No product fixes or saved-model
switch are included.

## Machine-readable evidence

| File | What it proves / does not prove |
|---|---|
| [artifacts.json](artifacts.json) | Independently remeasured Windows CI and localhost ON installers, hashes/signatures/install observations. They are different binaries; neither is signed |
| [ci-run.json](ci-run.json), [ci-artifacts.json](ci-artifacts.json), [ci-channel-evidence.txt](ci-channel-evidence.txt) | CI run/job/step provenance and dev channel. Release attachment and download-host mirror steps were skipped; archive sizes are not installer sizes |
| [ci-download-manifest.json](ci-download-manifest.json), [ci-SHA256SUMS.txt](ci-SHA256SUMS.txt) | Download-artifact metadata matching the independently measured Windows CI installer; no claim of public hosting or installed macOS acceptance |
| [environment.json](environment.json) | Real API/PGlite/site, saved model and intended versus observed feature flags, isolated profile boundary; no credentials |
| [journey-account-results.json](journey-account-results.json) | Initial sign-up/sign-in/pairing and offline/expiry/revocation/negative/typed/re-pair outcomes; preserves the intermittent native-secret read failure |
| [runtime-settings-results.json](runtime-settings-results.json) | Settings read-only baseline, D1 automatic and Retry recovery, actual native export and blocked ON probes |
| [diagnostics-native.json](diagnostics-native.json), [diagnostics-native-metadata.json](diagnostics-native-metadata.json) | Actual native diagnostics save, **1,785 bytes**, byte-identical copy; not an API diagnostics substitute |
| [429-provider-response.txt](429-provider-response.txt), [429-task-events.json](429-task-events.json), [429-correlation.json](429-correlation.json) | Actual forwarded HTTP status correlated to the unique task, complete 16-event history, one attempt, zero tools, absent marker and false Done. Raw provider headers/body were not retained |
| [429-generated-memory.json](429-generated-memory.json) | Actual installed task-generated summary and proposed workflow from the failed zero-tool 429 task; defective generation, not successful learning |
| [memory-results.json](memory-results.json) | Labelled fixture-only management, restart, delete/forget-all and per-bot OFF; original eight rows preserved; global OFF blocked |
| [memory-export-attempts.json](memory-export-attempts.json) | UI export failed: Chrome `canceled`, **0/2,559 bytes**, zero files, despite success copy |
| [memory-manual-fixtures-api-export.json](memory-manual-fixtures-api-export.json) | Separate API response with four manual fixtures; **not** an installed UI download |
| [isolated-model-results.json](isolated-model-results.json) | Supported beta missing-model refusal, no queued task, unchanged shared secrets; earlier driver assumptions classified and preserved |
| [feature-off-results.json](feature-off-results.json) | Genuine browser-OFF state and orderly beta shell/runtime quit; no live browser session/cleanup or genuine voice renderer-OFF claim |
| [off-packaging-results.json](off-packaging-results.json), [off-build.log.txt](off-build.log.txt), [off-package-retry.log.txt](off-package-retry.log.txt) | Two failed OFF packaging attempts (`read ECONNRESET`); OFF renderer/runtime built, but no OFF installer produced or installed |
| [secrecy-preservation.json](secrecy-preservation.json) | Timestamped actual-secret/representation/log/SQLite/API/native-docs/OCR scan and preserved settings, account, tasks, memory and markers; no credential values |
| [screenshot-redactions.json](screenshot-redactions.json) | Explicit opaque pairing-code redaction geometry and hashes; private original retained outside the PR |

## Screenshots — 56 retained captures

Filenames are historical labels, not acceptance assertions. In particular,
`07-settings-saved` is a **read-only** saved-values capture; `11`–`13` are
uncontrolled attempts; `18` is a later `continue` task. The unique 429 task's
matching Done strip is in **`failure-pending-kill.png`**. All screenshots were
reviewed using five contact sheets, with critical images also viewed full-size.

| Capture | Interpretation |
|---|---|
| [00-ci-installer-launch.png](00-ci-installer-launch.png) | CI installer installed/launches; not localhost journey acceptance |
| [01-local-installer-launch.png](01-local-installer-launch.png) | Separate installed localhost ON rebuild launches |
| [02-web-account.png](02-web-account.png) | Real website account/trial after sign-up |
| [02b-web-signin.png](02b-web-signin.png) | Real website sign-in |
| [03-web-code.png](03-web-code.png) | Real code-mint screen; pairing-code line explicitly redacted, not exposed |
| [04-before-deeplink.png](04-before-deeplink.png) | Installed app before OS hand-off |
| [04-intake-check.png](04-intake-check.png) | Preserved code-intake state |
| [05-deeplink-direct-workspace.png](05-deeplink-direct-workspace.png) | OS deep link reaches entitled workspace directly |
| [06-settings-open.png](06-settings-open.png) | Saved endpoint/model loaded; empty replacement-key field |
| [07-settings-saved.png](07-settings-saved.png) | Same saved values, not a new settings save |
| [08-bot-dialog.png](08-bot-dialog.png) | New-bot dialog |
| [09-bot-form.png](09-bot-form.png) | Actual folder/permission input |
| [10-bot-created.png](10-bot-created.png) | Bot created on real installed runtime |
| [11-approval-pending.png](11-approval-pending.png) | Early uncontrolled attempt; not controlled journey PASS |
| [12-approval-approved.png](12-approval-approved.png) | Early uncontrolled attempt; not exactly-once PASS |
| [13-pre-kill-ask.png](13-pre-kill-ask.png) | Early uncontrolled pre-kill capture; not D2 acceptance |
| [18-rate-limit-marked-done.png](18-rate-limit-marked-done.png) | Later `continue` task; not the uniquely correlated 429 task |
| [19-before-runtime-stop.png](19-before-runtime-stop.png) | D1 pre-stop workspace |
| [20-runtime-stopped-blocking.png](20-runtime-stopped-blocking.png) | D1 blocks the workspace, names recovery and offers controls |
| [21-runtime-auto-recovered.png](21-runtime-auto-recovered.png) | Same installed window recovers onto a new runtime port |
| [22-browser-flag-on-unavailable.png](22-browser-flag-on-unavailable.png) | Intended ON still shows disabled browser; ON acceptance BLOCKED |
| [23-voice-flag-on-unavailable.png](23-voice-flag-on-unavailable.png) | Voice unavailable; status route unmounted and actual microphone denied |
| [24-memory-per-bot-opt-in.png](24-memory-per-bot-opt-in.png) | Fresh labelled fixture bot defaults OFF |
| [25-memory-enabled-empty.png](25-memory-enabled-empty.png) | Fixture opt-in ON, zero entries |
| [26-memory-manually-seeded-fixtures.png](26-memory-manually-seeded-fixtures.png) | Four manual API fixtures, not task-generated learning |
| [27-memory-edited.png](27-memory-edited.png) | Real UI fixture edit |
| [28-memory-search-hit.png](28-memory-search-hit.png) | Positive fixture search returns one expected row |
| [29-memory-search-no-matches.png](29-memory-search-no-matches.png) | Negative fixture search returns zero rows |
| [30-memory-manual-workflow-confirm-dismiss.png](30-memory-manual-workflow-confirm-dismiss.png) | Manual fixture workflow confirmation/dismissal |
| [31-memory-export-ui-result.png](31-memory-export-ui-result.png) | Success copy despite canceled UI download; not successful export |
| [32-memory-persisted-direct-relaunch.png](32-memory-persisted-direct-relaunch.png) | Full app relaunch preserves four fixture rows/opt-in and opens workspace |
| [33-memory-confirm-delete.png](33-memory-confirm-delete.png) | Delete awaits explicit confirmation; four rows remain |
| [34-memory-deleted.png](34-memory-deleted.png) | Confirmed fixture delete leaves three rows |
| [35-memory-confirm-forget-all.png](35-memory-confirm-forget-all.png) | Forget-all awaits explicit confirmation; three rows remain |
| [36-memory-forgotten-empty.png](36-memory-forgotten-empty.png) | Confirmed fixture forget-all leaves zero rows |
| [37-memory-per-bot-off-is-not-global-off.png](37-memory-per-bot-off-is-not-global-off.png) | Per-bot OFF still has five tabs; not global-OFF proof |
| [38-rate-limit-created-bogus-learned-workflow.png](38-rate-limit-created-bogus-learned-workflow.png) | Actual defective learned workflow from the zero-tool 429 task |
| [39-runtime-blocked-before-retry.png](39-runtime-blocked-before-retry.png) | D1 second stop, before Retry/native export |
| [40-runtime-recovered-after-retry.png](40-runtime-recovered-after-retry.png) | D1 same-window recovery after Retry |
| [42-control-plane-offline-not-expired.png](42-control-plane-offline-not-expired.png) | Offline semantics, cached trial/history; wording is not literal "Not connected" |
| [43-expired-plan-read-only-history.png](43-expired-plan-read-only-history.png) | Genuine temporary SQL expiry blocks starts, retains history |
| [44-device-revoked-sign-in-again.png](44-device-revoked-sign-in-again.png) | Revoked computer reason/action, workspace hidden |
| [45-pairing-wrong-code.png](45-pairing-wrong-code.png) | Wrong-code generic refusal; input cleared |
| [46-pairing-used-code.png](46-pairing-used-code.png) | Consumed-code generic refusal; input cleared |
| [47-pairing-expired-code.png](47-pairing-expired-code.png) | SQL-expired genuine-code refusal; input cleared |
| [48-typed-code-paired-workspace.png](48-typed-code-paired-workspace.png) | Typed pairing returns 200 and reaches workspace |
| [49-same-installation-repair-no-409.png](49-same-installation-repair-no-409.png) | Same-installation re-pair returns 200, no 409 |
| [50-isolated-missing-model-not-queued.png](50-isolated-missing-model-not-queued.png) | Missing model disabled composer/Send, no queued task |
| [51-browser-genuine-flag-off-placeholder.png](51-browser-genuine-flag-off-placeholder.png) | Genuine browser-OFF placeholder; no session/control, not ON proof |
| [failure-account-pairing.png](failure-account-pairing.png) | Preserved failed account-driver capture; not overwritten with a pass |
| [failure-account-repair.png](failure-account-repair.png) | Preserved failed account-driver capture; later re-pair outcome recorded separately |
| [failure-isolated.png](failure-isolated.png) | Preserved incorrect-route driver capture; correct-route OFF probe is separate |
| [failure-memory-export-cdp.png](failure-memory-export-cdp.png) | Preserved canceled-download failure capture |
| [failure-memory-manage.png](failure-memory-manage.png) | Preserved failed management-driver capture; fixture outcomes classified separately |
| [failure-memory-setup.png](failure-memory-setup.png) | Preserved failed setup-driver capture; not treated as generated learning |
| [failure-pending-kill.png](failure-pending-kill.png) | **Matching unique 429 goal shows Done**, while bot header still says Working; zero tools and absent marker |

## Redaction and preserved private material

Only `03-web-code.png` received an explicit opaque pairing-code rectangle and
redaction label. Pixel comparison records both the opaque rectangle and the wider
label-inclusive changed bounds; all pixels outside those bounds are unchanged.
Negative code screenshots were taken after clearing the input. The original unredacted
code image, account password/codes/link, secret values/baselines, OCR text,
SQLite/WAL, raw private state and installer binaries stay **outside the PR**.
Native diagnostics were scanned and copied byte-for-byte; API memory export is
separately labelled and is never presented as a native downloaded file.
Public packaging-log copies remove ANSI escapes and trailing whitespace; their
private originals remain intact.

The original bot's eight memory rows, the defective 429-generated entries, all
six tasks, and both old **`xx`** marker files were preserved. Only the labelled
fixture bot's entries were deleted/forgotten, with explicit confirmation.
