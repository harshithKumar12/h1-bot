# Real-model resume smoke (H7 + L10)

`bun run smoke:real` is the repeatable version of the H7 check: the local
server runs a real model, is killed while an approval is pending, restarts on
the same database, re-asks for the shell approval and finishes the task.

It also covers L10: the bot is created with its own workspace folder, so the
task must run and write `report.md` inside that folder, and the per-bot sandbox
under the app-data workspace root must never be created for it. A second leg
switches the bot to `draft_and_wait` and proves that even a tier-0 workspace
command still asks a human.

The script owns a throwaway workspace under the OS temp directory. It never
touches your real data directory, your bots, or the OS credential store for the
duration of the run.

## What it proves

| Check | Meaning |
|---|---|
| `bound folder` | The bot's configured folder is what the API reports back on create. |
| `approval asked once` | The tier-2 shell step produced exactly one pending request before the kill. |
| `parked when killed` | After the restart the task is reported as waiting for approval, not running. |
| `stale lease taken over` | The resumed run owns the task's lease; the dead child pid is not the owner. |
| `fresh approval after restart` | The resumed step asks again with a new request id. |
| `approval asked once again` | Only one request is open after the resume. |
| `resumed step` | The restarted run emitted a `step.start` event with `resumed: true`. |
| `done` | The task reached `done` (not `failed`/`cancelled`). |
| `executed once` | The approved command appended exactly one marker, so the retry did not double-run it. |
| `report.md in bound folder` | The agent wrote `report.md` inside the bot's folder. |
| `no sandbox for bound bot` | No `<workspaceRoot>/<botId>` sandbox was created for a bot with its own folder. |
| `draft waits` | Under `draft_and_wait` the workspace command asks a human. |
| `draft command` | That ask carries the `mkdir smoke-draft` command. |
| `draft cancelled` | The draft leg can be cancelled while the ask is open. |
| `logs clean` | No `.env` value (key, base URL, URL credentials) appeared in either server's output. |

Any `FAIL` line makes the command exit non-zero.

## 1. Create the dev `.env`

The app normally reads its key from the OS credential store. For this smoke
only, a dev-only source reads a `.env` file. Copy the template at the repo root:

```sh
cp .env.example .env
```

Fill in the three values. Keep the names exactly as they are; they map onto the
harness OpenAI-compatible provider config:

```dotenv
API_KEY=your-key
BASE_URL=https://your-gateway.example/v1
MODEL_NAME=provider/model-id
```

- `MODEL_NAME` — `<provider>/<model>`. The part before the first `/` is the
  provider id (for example `deepseek`), the rest is the model id sent to the
  endpoint. A bare model id uses provider `openai`.
- `BASE_URL` — the OpenAI-compatible endpoint.
- `API_KEY` — answered for every `model.<provider>.apiKey`.

`.env` is gitignored (`.gitignore` ignores `.env` and `.env.*`, with
`!.env.example` as the only exception). Do not commit it.

## 2. Enable the dev source

The `.env` source is refused unless `H1BOT_DEV_ENV=1`, and it always refuses
`NODE_ENV=production` and packaged builds. The smoke sets the switch for you in
the child server; you only need to point it at the file if it is not
`./.env`:

```sh
# Optional: read .env from another location
export H1BOT_DEV_ENV_FILE=/absolute/path/to/.env
```

On PowerShell:

```powershell
$env:H1BOT_DEV_ENV_FILE = 'D:\path\to\.env'
```

## 3. Run it

From the repo root:

```sh
bun run smoke:real
```

Requirements:

- `bun install` has run at the repo root **and** in `packages/opencode-core`; the
  harness loads the vendored SDK, which resolves its siblings from that
  workspace's `node_modules`. Without it the run fails with
  `core_unavailable` / `Cannot find package '@h1bot/client'`.
- The endpoint in `BASE_URL` is reachable and accepts the model in `MODEL_NAME`.
- Ports are free; the server binds an ephemeral loopback port.
- Budget up to ~5 minutes. The script waits up to 180 s for each approval and
  240 s for completion.

A healthy run ends like this:

```
PASS bound folder
PASS approval asked once
PASS parked when killed
PASS stale lease taken over
PASS fresh approval after restart
PASS approval asked once again
PASS resumed step
PASS done
PASS executed once
PASS report.md in bound folder
PASS no sandbox for bound bot
PASS draft waits
PASS draft command
PASS draft cancelled
PASS logs clean
elapsed: 31.2s
RESULT: PASS
```

## 4. Keep the workspace for debugging

The temp workspace is deleted on success and on failure. To keep it:

```sh
H1BOT_SMOKE_KEEP=1 bun run smoke:real
```

The script then prints `kept: <path>` so you can inspect the SQLite database,
the event log and `report.md`.

## How the run works

1. Parent process creates a temp data dir and workspace, then loads `.env`
   through the shared redactor.
2. Parent spawns a child Bun process that runs the local server
   (`scripts/smoke/real.ts serve`). The child uses the dev `SecretsPort` and the
   OpenAI-compatible provider built from `.env`. The child gets
   `H1BOT_WORKSPACE_ROOT` pointing at `<temp>/workspaces`, which does not exist
   yet: the server has to create it.
3. Parent creates a bot with `workspaceDir` set to `<temp>/workspace`, an
   explicit folder the task must stay inside, and a two-step task. The first
   step is a tier-2 shell action under the default `act_within_limits`
   autonomy, so it must ask; the second uses the write tool to create
   `report.md`.
4. Parent waits for the ask, checks there is exactly one, then force-kills the
   child (SIGKILL / `taskkill /T /F`) while that ask is still pending.
5. After the lease TTL expires (~2 s), the parent starts a second child on the
   same database. The restarted process takes over the stale lease; the task is
   still durably `waiting_approval`, so it is parked rather than reclaimed as a
   crashed `running` task.
6. Parent resumes the task, which re-runs the step and asks again with a new
   request id: the original approval promise was in memory and died with the
   process.
7. Parent approves the resumed step and waits for `done`, then checks that the
   marker file contains exactly one `x`, that `report.md` exists inside the
   bot's folder, and that no per-bot sandbox was created.
8. Parent switches the bot to `draft_and_wait`, starts a one-step task whose
   only action is `mkdir smoke-draft`, and asserts the ask appears anyway, then
   cancels the task.

The two-step shape is what makes the resume meaningful: the resumed step must
go through the permission gate again, and only then does the model reach the
final write step. The marker file is what makes "exactly once" meaningful.

## Troubleshooting

- **`no .env file was readable at …`** — the file is missing, or
  `H1BOT_DEV_ENV_FILE` points at the wrong path. Set the variable or run from
  the repo root with `./.env`.
- **`The .env file … has no API_KEY` / `no BASE_URL` / `no MODEL_NAME`** — the
  named variable is missing or empty. The message never prints a value.
- **`The .env secret source is not available when NODE_ENV=production`** — the
  shell has `NODE_ENV=production`. Unset it for the smoke.
- **`server did not answer within 30000ms`** — the child died during startup.
  The message includes the tail of its captured output, which has already been
  passed through the redactor.
- **`waiting_approval timed out`** — the model never asked for the shell step.
  Check that the endpoint accepts the model and that tool use is enabled. If the
  reported task state is `failed` with
  `[fatal/core_unavailable] The local harness could not be started`, the
  vendored SDK did not load: run `bun install` in `packages/opencode-core`.
- **`done timed out`** — the model stalled after the second approval. The
  workspace is deleted unless `H1BOT_SMOKE_KEEP=1`; rerun with it to inspect the
  events.
- **`FAIL executed once`** — the approved command ran twice (the marker file is
  not exactly `x`), or it never ran (no marker). Check the resumed attempt's
  tool result in the event history.
- **`FAIL report.md in bound folder`** — the agent wrote outside the bot's
  folder, or the folder binding was lost. Check that the bot was created with
  `workspaceDir` and that `no sandbox for bound bot` behaves as expected.
- **`FAIL draft waits`** — `draft_and_wait` auto-approved a workspace command.
  The autonomy switch is per bot; check the `PUT /api/harness/autonomy` call
  succeeded before the draft task started.
- **`FAIL logs clean`** — a `.env` value appeared in the child output. Treat it
  as a real leak: the smoke deliberately fails rather than hiding it.
- **Windows file lock on the database** — a file-backed runtime stays locked
  after `close()` in the same process. That is why the script always restarts a
  new process on the same database instead of reopening it in-process.

## Safety notes

- Values are held in memory only. `list()` returns secret names, never values.
- The dev source is read-only: `set()` and `delete()` throw.
- The base URL is only redacted when it carries credentials (userinfo or a
  sensitive query parameter); the full URL plus its credential fragments are
  registered with the shared redactor.
- The smoke uses a fake entitlement cache (`acct_smoke`) in its temp data dir
  so the plan gate does not block the run. Nothing is written to your account.
