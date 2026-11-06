# Real-model resume smoke (H7)

`bun run smoke:real` is the repeatable version of the H7 check: the local
server runs a real model, is killed mid-step, restarts on the same database,
re-asks for the shell approval and finishes the task.

The script owns a throwaway workspace under the OS temp directory. It never
touches your real data directory, your bots, or the OS credential store for the
duration of the run.

## What it proves

| Check | Meaning |
|---|---|
| `reclaimed` | The restarted server reclaimed the dead run's lease. |
| `resumable` | The task was still resumable after the crash. |
| `resumed step` | The restarted run emitted a `step.start` event with `resumed: true`. |
| `done` | The task reached `done` (not `failed`/`cancelled`). |
| `report.md` | The agent wrote `report.md` in the smoke workspace. |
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
PASS reclaimed
PASS resumable
PASS resumed step
PASS done
PASS report.md
PASS logs clean
elapsed: 42.7s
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
   OpenAI-compatible provider built from `.env`.
3. Parent creates a bot and a two-step task. The first step needs shell
   approval (`mkdir smoke-dir`); the second uses the write tool to create
   `report.md`.
4. Parent approves the first step, waits until the run is in progress, then
   force-kills the child (SIGKILL / `taskkill /T /F`).
5. After the lease TTL expires (~2 s), the parent starts a second child on the
   same database. The runtime reclaims the dead run.
6. Parent approves the resumed shell step again and waits for `done`.
7. Parent reads diagnostics and the event history, checks the six conditions
   above and cleans up.

The two-step shape is what makes the resume meaningful: the resumed step must
go through the permission gate again, and only then does the model reach the
final write step.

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
  Check that the endpoint accepts the model and that tool use is enabled.
- **`done timed out`** — the model stalled after the second approval. The
  workspace is deleted unless `H1BOT_SMOKE_KEEP=1`; rerun with it to inspect the
  events.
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
