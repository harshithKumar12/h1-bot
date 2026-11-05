# Automation, MCP, templates, triggers (packages/automation)

- **Owner session:** S8
- **Checklist items:** X1–X10, M1–M3, P16

## Purpose

Paid-plan automation manager: triggers, workflows, agents, execution engine over the
durable runner + permission engine + human approval. MCP tool hosting, templates, plan
gating via `EntitlementPort`.

The package owns orchestration only. It depends on `@h1bot/contracts` ports and never
on another feature package:

- `RuntimePort` — every workflow run creates a durable task and checkpoints each step.
- `PermissionPort` — every tool call is checked before it reaches an adapter; risky
  calls wait for human approval.
- `EntitlementPort` — automation and integrations fail closed unless the account has
  an active paid plan with the matching feature.
- `SecretsPort` — integration credentials are read at call time and never stored or
  logged by this package.

## What is implemented

| Item | Surface |
|---|---|
| X1 | `TriggerRegistry` + `AutomationManager`: scheduled (cron), webhook (HMAC + timestamp + delivery dedupe), event, manual |
| X2 | `WorkflowEngine`: conditions, action catalog, branches, bounded loops, per-step checkpoints |
| X3 | `AgentPlanner`, `AgentRegistry`, `AutomationManager.runAgent`: deterministic task frame, tool allow-list, delegation |
| X4 | `ExecutionEngine` with browser, computer, API and MCP adapters |
| X5 | Every run goes through `RuntimePort`; every tool call goes through `PermissionPort` and approval |
| X6 | `AutomationGate`, `availableFor`: automation/integrations require a paid entitlement |
| X7 | `McpClient`, HTTP/stdio transports, `McpToolHost`, remote tools exposed as `mcp:<server>/<tool>` |
| X8 | `TemplateRegistry` + `BUILTIN_TEMPLATES`, rendered into `run_task` |
| X9 | `ExternalTriggerSource` polling with cursor/ledger dedupe |
| X10 | `AutomationManager` facade: registries, gates, events, notifier, ledger |
| P16 | `reviewDelegation`: denies self/cycles/cross-account/depth/limit/escalation; escalates risky hand-offs |

Post-MVP items are implemented but disabled by default (see flags).

## Feature flags

`resolveFlags()` defaults every NEXT item to `false`:

| Flag | Item | Enables |
|---|---|---|
| `memory` | M1 | `MemoryService` remember/recall/forget |
| `learnedWorkflows` | M1 | `LearnedWorkflowStore` proposals from successful runs |
| `alwaysOn` | M2 | `AlwaysOnScheduler`, proactive policies |
| `cloudVm` | M3 | `CloudVmRunner` over an injected `CloudRunnerProvider` |
| `delegation` | P16 | `AutomationManager.delegate` and rule evaluation |

Calling a disabled feature throws `AutomationError` with code `feature_disabled`.

## Public API

```ts
import { AutomationManager } from '@h1bot/automation'

const manager = new AutomationManager({
  runtime,        // RuntimePort
  permission,     // PermissionPort
  entitlement,    // EntitlementPort
  secrets,        // SecretsPort (optional; integrations fail closed without it)
  flags: { memory: false, learnedWorkflows: false, alwaysOn: false, cloudVm: false, delegation: false },
})
```

Key calls:

- Workflows: `registerWorkflow`, `listWorkflows`, `runWorkflow`
- Triggers: `registerTrigger`, `listTriggers`, `fireManualTrigger`, `handleWebhook`,
  `handleEvent`, `tick`, `registerExternalSource`
- Agents: `registerAgent`, `planAgent`, `runAgent`, `reviewDelegationRequest`, `delegate`
- Tools: `registerToolAdapter`, `executeTool`, `addMcpServer`, `callMcpTool`, `createMcpHost`
- Integrations/templates: `listIntegrations`, `registerIntegration`, `listTemplates`, `renderTemplate`
- Flags: `remember`, `recall`, `forget`, `observeLearnedWorkflow`, `registerProactivePolicy`,
  `startAlwaysOn`, `stopAlwaysOn`, `registerCloudProvider`, `runOnCloud`

Runs return a result object. Validation and authorisation errors are thrown; engine-level
failures come back as `status: 'failed'` so a trigger loop cannot crash the caller.

## Safety model

- Adapters fail closed when no driver is registered (browser, computer, API, MCP).
- The API adapter requires https, rejects private hosts, honours an optional host
  allow-list, enforces timeouts, truncates responses and scrubs the credential out of
  the result.
- The MCP host routes `tools/call` through `ExecutionEngine` so permission and approval
  always apply.
- MCP server config rejects credential-shaped headers; secrets are resolved through
  `SecretsPort` at call time.

## Commands

```bash
bun run --filter @h1bot/automation build
bun run --filter @h1bot/automation typecheck
bun run --filter @h1bot/automation test
bun run --filter @h1bot/automation lint
```

## Contract limitations

Tracked in `docs/CONTRACT-REQUESTS.md`:

- `RuntimePort` has no `appendEvent`, so automation events go through the local
  `AutomationEventSink` instead of the durable task event log.
- There are no SQLite table names for automation definitions, memory or the trigger
  ledger; in-memory registries are used until S4/S0 add them.
