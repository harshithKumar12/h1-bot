# Migration reservations

Two independent, **forward-only** sequences:

| Sequence | Location | Shape | Owner |
|---|---|---|---|
| Control plane (Postgres) | `apps/api/src/adapters/postgres/migrations/` | `NNN_lower_snake.sql` | S2 (`apps/api`) |
| Desktop (SQLite) | `packages/runtime/src/migrations.ts` (`MIGRATIONS`) | `NNNN_lower_snake` | S4 (`packages/runtime`) |

Rules:

1. **Reserve before you write.** Pick the next free number in the sequence, add
   a row here, then land the migration on your branch. Never reuse a number and
   never renumber a landed migration; an unmerged reservation is renumbered by
   its owner when another branch lands first (rule 6).
2. **Never edit a shipped migration.** Both runners hash the history and refuse
   a database whose applied prefix does not match. Fix forward with a new file.
3. **One feature per number.** A reservation is exclusive even if it ends up
   containing several tables.
4. **Reservations are not claims of work.** A row here means the number is held;
   the feature is not done until its owner records the gates in
   `docs/PROGRESS.md`.
5. Migrations add tables/columns only. No `DROP`, no `TRUNCATE`, no rewriting
   shipped rows.
6. **Migrations are appended in land order: array order must equal numeric order,
   and a number reserved by an unmerged branch is not held — whichever branch
   merges second renumbers.**

## Applied today

- Control plane: `001_init.sql`, `002_account_profile_name.sql`,
  `003_pairing_codes.sql`.
- Desktop: `0001_initial`, `0002_task_progress_index`,
  `0003_automation_tables`, `0004_automation_templates`,
  `0005_durable_approvals`, `0006_budgets`, `0007_audit_and_progress`,
  `0008_triggers_and_delegation`, `0009_notifications`, and `0012_ports` (on
  `fb9-connectors`; its number is provisional until `0011_memory` lands — rule 6
  and the note below).

## Reservations

### Control plane (next free after these: `006`)

| Tag | Number | File | Feature | Feature flag | Owner | State |
|---|---|---|---|---|---|---|
| **F1** | `004` | `004_feedback_waitlist.sql` | `POST /feedback` and `POST /waitlist`: feedback rows and a unique waitlist entry per address | `feedback`, `waitlist` | S2 (contract: C0) | reserved |
| **A1** | `005` | `005_approval_links.sql` | Approval-link relay: installs, paired devices, pending request envelopes, queued signed decisions | `approval-link-relay` | S2 (contract: C0) | reserved |

F1 and A1 are contract reservations from `packages/contracts`; no `.sql` file is
added by that branch. The OpenAPI is in `packages/contracts/openapi/api.yaml`
(`/feedback`, `/waitlist`, `/approval-links`, `/approval-links/{linkId}`,
`/approval-links/{linkId}/decisions`, `/approval-decisions`). The relay design,
including its threat model, is `apps/api/docs/APPROVAL-RELAY.md`.

### Desktop (next free after these: `0013`)

| Tag | Number | Name | Feature | Feature flag | Owner | State |
|---|---|---|---|---|---|---|
| **R1** | `0010` | `0010_runbook_catalog` | Runbook catalog: reusable, versioned runbooks and their ordered steps (`RunbookCatalogPort`) | `runbook-catalog` | S4 (contract: C0) | reserved |
| **M1** | `0011` | `0011_memory` | Scoped persistent memory (`MemoryPort`), superseding the generic `automation_memory` shape where needed | `memory` | S4 (contract: C0) | reserved |
| **P1** | `0012` | `0012_ports` | Connector inbox, claim-once nudge ledger and resume cursors (`connector_nudges`, `connector_dedupe`, `connector_cursors`); driver sessions keep no table yet, and transcription stores no audio | `connectors`, `browser-driver`, `computer-driver` | S4 (contract: C0), claimed by FB9 (`fb9-connectors`, PR #38) | claimed, landed on the branch; number provisional until M1 merges (rule 6) |

The port contracts are in `packages/contracts/src/ports/{runbook,connectors,memory,browser-driver,computer-driver,transcription}.ts`
with in-memory doubles in `src/mocks/`. `TranscriptionPort` is intentionally
stateless: audio is passed in memory and never stored.

`0012_ports` therefore is provisional. It landed on `fb9-connectors` while
`0010_runbook_catalog` (R1) and `0011_memory` (M1) were still unmerged
reservations, which is exactly the case rule 6 covers: the reservation holds
nothing, so this branch is the one that renumbers when M1 lands. On that rebase
the row is renamed to the next number after `0011_memory` (expected `0013`) and
set **after** `0011_memory` in `MIGRATIONS`, so array order continues to equal
numeric order. It is not renamed before M1 is on `main`.

## Claiming a number

1. Open the sequence's list above and take the lowest free number.
2. Add a row with tag, number, file/name, feature, flag and owner, and commit it
   with the migration.
3. Land the migration behind its feature flag; with the flag off, the shipped
   path must behave exactly as before.
4. Record the gates in `docs/PROGRESS.md` and tick the checklist item — not this
   file.

If two branches reserve the same number, the later merge keeps its row and
renumbers its own migration to the next free number. A shipped number is never
moved.
