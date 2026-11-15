# `@h1bot/skills-agency` (owner: S11)

A pinned snapshot of the **engineering** division and **examples** from
[`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents), parsed into a
typed role catalog, plus four runbooks that delegate each phase to a role sub-agent.

Nothing here is fetched at build or run time except by the vendoring script, which a human
runs on purpose; the app reads the committed catalog.

## Vendored snapshot

| | |
|---|---|
| Repository | `https://github.com/msitarzewski/agency-agents` |
| Commit | `8ae6164602c95ca78828b148b9052460ee426885` |
| License | MIT (upstream `LICENSE` kept verbatim) |
| Scope | `engineering/**/*.md`, `examples/**/*.md` |
| Excluded | `examples/nexus-spatial-discovery.md` (recorded in `MANIFEST.json`) |
| Files | 71 markdown files: 66 engineering roles, 5 examples |

`vendor/agency-agents/` holds the upstream files **byte for byte**: no rewrites, no
renames, no phone-home patches needed. `MANIFEST.json` pins the commit, the scope, the
exclusion, and a SHA-256 and byte count per file; `test/catalog.test.ts` re-hashes every
recorded file and refuses a snapshot that drifted. Attribution and the "Open source
licenses" entry are in the repository root `NOTICE`.

## Build

```bash
bun run --filter @h1bot/skills-agency build   # build-catalog --check, then tsc
bun run --filter @h1bot/skills-agency test    # 21 tests, 2 files
bun run --filter @h1bot/skills-agency lint
```

`src/generated/catalog.ts` is generated, and `--check` fails when it is stale. To refresh
the snapshot deliberately:

```bash
git clone https://github.com/msitarzewski/agency-agents /tmp/agency-agents
git -C /tmp/agency-agents checkout 8ae6164602c95ca78828b148b9052460ee426885
cd packages/skills-agency
bun run vendor --from /tmp/agency-agents
bun run build:catalog
```

## Catalog

`AGENCY_CATALOG.roles` has one entry per engineering file: `id` (the file stem), `name` and
`description` from the file, the full prompt text (embedded, so no run-time file read), the
H2 sections as `skills`, and `toolNeeds` inferred deterministically from the prompt text.
Each need carries the evidence line that produced it, so a wrong inference is traceable to
a sentence rather than a mystery.

`toolNeeds` families are `workspace_read`, `workspace_write`, `shell`, `network`, `browser`,
plus the catalog-only facts `secrets` and `delegation`. Only the executable families can be
granted: `expandToolNeeds` turns them into the exact tool names the policy gate knows
(canonical plus aliases), a write need also grants read, and
`permissionLevelForNeeds`/`riskTierForNeeds` derive the bot permission level and risk tier.

## Runbooks

`RUNBOOKS` holds four definitions - **Startup MVP Build**, **Enterprise Feature Build**,
**Multi-Channel Marketing Campaign**, **Incident Response**. Each asks one goal question,
then names a role and an executable tool need per step, in four or more phases that each
end at a checkpoint a human approves. `validateRunbooks` is called when the runbook service
starts, so a role that was renamed upstream, a tool need the role never declared, or a step
that dropped `{{goal}}` fails at boot instead of mid-run.

`planRunbook` is the delegation plan: one entry per step with the role name, the plan
permission level, the risk cap and the exact `allowedTools` the child receives. The cap
follows the tier the policy table assigns to the family the step was granted, so a delegation
never silently refuses work it just allowed: read-only steps are floored at `tier1` because
`DelegationSpec` in the frozen contracts excludes `tier0`; writers cap at `tier2` (below
deletes, credentials and out-of-workspace paths); shell, network and browser steps cap at
`tier3`, which always asks the parent's human and never reaches `tier4`.
