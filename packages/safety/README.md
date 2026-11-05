# Safety, secrets, local API guard (packages/safety)

- **Owner session:** S6
- **Checklist items:** P1–P15, R10 (workspace side)

## Purpose

Permission engine in front of every tool call, bounded workspace, human-approval
gate, OS-backed `SecretsPort` (Windows Credential Manager / macOS Keychain),
redaction, and the local API guard (per-launch token, host allow-list, origin +
fetch-metadata checks, CSP, frame protection).

The package is the only place that decides whether a tool call may run. Callers
never touch the filesystem, a shell or a credential store directly.

## Mapping to the checklist

| Item | Where |
| --- | --- |
| P1 human approval gate | `src/permissions/approval-gate.ts` |
| P2 permission levels | `src/permissions/levels.ts`, `policy.ts` |
| P3 bounded workspace | `src/workspace/bounded-workspace.ts`, `paths.ts` |
| P4 approval UX records | `ApprovalGate.create/listPending/decide`, `ApprovalStore` seam |
| P5 safe tool execution | `src/execution/safe-executor.ts`, `tool-input.ts`, `shell-runner.ts` |
| P6 permission engine | `src/permissions/engine.ts` |
| P7 per-launch token | `src/local-api/token.ts`, `guard.ts` |
| P8 loopback bind + host allow-list | `assertLoopbackBind`, `LocalApiGuard.checkHost` |
| P9 origin allow-list | `LocalApiGuard.checkOrigin` |
| P10 fetch-metadata checks | `LocalApiGuard.checkFetchMetadata` |
| P11 method/body limits | `LocalApiGuard.checkBody` |
| P12 CSP + frame protection | `src/local-api/headers.ts` |
| P13 no token in URLs | `LocalApiGuard.checkToken` |
| P14 OS secret store | `src/secrets/{os,windows,macos,keys}.ts` |
| P15 redaction | `src/redaction/redactor.ts`, `src/secrets/redacting.ts` |
| R10 workspace side | `src/workspace/journal.ts` (checkpoints/wiring are S4) |

## How a tool call runs

```ts
const engine = new PermissionEngine({ gate })
const executor = new SafeExecutor({ engine })

const result = await executor.execute(
  { botId, taskId, workspaceDir, level: 'workspace_write' },
  { name: 'write_file', input: { path: 'notes/todo.md', content: '…' } },
)
```

`execute` is the only entry point:

1. `PermissionEngine.evaluate` classifies the call (level × tool category × path).
   Paths that escape the workspace are denied, never approvable.
2. `PermissionEngine.authorize` blocks for a human decision when the policy says
   `ask`, consumes that approval and returns a single-use grant.
3. `SafeExecutor` consumes the grant, validates the input against a strict schema,
   snapshots what it is about to change, runs the bounded operation, redacts the
   result and writes an audit entry that holds no input or output.

Refusals throw `SafetyError` (fatal) or `ApprovalRequiredError`; both carry a
stable `safetyCode` from `src/errors.ts`.

### Permission levels

| Level | Read | Write | Delete | Shell | Network / browser / computer |
| --- | --- | --- | --- | --- | --- |
| `read_only` | allow | deny | deny | deny | ask |
| `workspace_write` | allow | allow | ask | deny | ask |
| `restricted_shell` | allow | allow | ask | allow\* | ask |

\* Dangerous programs (`rm`, `del`, `powershell`, `cmd`, …) are denied; network
programs ask; unknown programs ask; only a read-only allow-list runs without a
prompt. Shell calls never go through a shell: argv arrays are executed directly,
and a `command` string is tokenized with shell metacharacters refused.

### Approvals

- Each approval is bound to one tool, one exact input (fingerprint), one task,
  one bot and one workspace, and is single-use (`consume`).
- "Always approve" flags are scoped to a task or a bot, expire, and have a use
  cap. Mandatory approvals (delete, network, browser, computer) cannot be
  remembered.
- `ApprovalStore` is a seam: S4 can back it with SQLite without changing callers.

### Workspace journal

`WorkspaceJournal.snapshot([...paths])` records files and directory trees (bounded
by file count, file size, total size and depth) and never follows symlinks.
`revert(id)` recreates what existed, then deletes what did not, deepest first. The
`snapshotId` on a successful write/delete/move result is what S4's checkpoint
layer should store.

## Local API guard

```ts
const guard = new LocalApiGuard({ token, port }) // bind with assertLoopbackBind('127.0.0.1')
server.on('request', guard.middleware())
```

Every request must carry the per-launch token in `Authorization: Bearer` or
`x-h1bot-token`; tokens in the query string are rejected. The `Host` header must
be a literal loopback name and the listening port (defeats DNS rebinding), the
`Origin` must be loopback or a declared app origin, browser fetch metadata may not
describe a navigation or a subresource, bodies must be JSON with a declared and
bounded `Content-Length`, and cookies are refused. Responses always carry CSP and
frame protection.

`redactRequestHeaders` and `Redactor` are the logging helpers for S7; they never
emit token or cookie values.

## Secrets

`createOsSecrets()` returns a `SecretsPort`:

- **Windows** — Windows Credential Manager (generic credential) via PowerShell
  P/Invoke; the secret value travels on stdin, never in argv.
- **macOS** — `security` with the command list on stdin plus a key-name index
  item, so `list()` never needs to read values.
- **Linux** — no store ships today; construction throws
  `SecretStoreUnavailableError` rather than writing plaintext somewhere.

Values are stored encoded (`h1b1.` + base64url) so a raw value is not visible to
process-listing tools. `RedactingSecrets` wraps any store, registers values with
the `Redactor`, and re-checks that a value is not the redaction placeholder.

**Never** log, echo or persist a secret. Use `SecretsPort` only.

## Limits and known gaps

- `revert` is exposed by `SafeExecutor`, but checkpoint ids, retention and task
  wiring belong to S4 (R10 stays unticked until that lands).
- `network`, `browser` and `computer` tools have permission profiles but no local
  implementation; `execute` refuses them with `tool_not_supported`.
- The shell allow/deny lists are a mitigation, not a sandbox. A program on the
  read-only list can still read files the OS lets this user read; use OS
  sandboxing for stronger isolation.
- Secret stores are platform-specific and exercised through injected command
  runners in tests; no test touches the real Credential Manager or Keychain.

## Commands

```bash
bun run --filter @h1bot/safety build
bun run --filter @h1bot/safety typecheck
bun run --filter @h1bot/safety test
bun run --filter @h1bot/safety lint
```
