# Migration reservations

Two independent, **forward-only** sequences:

| Sequence | Location | Shape | Owner |
|---|---|---|---|
| Control plane (Postgres) | `apps/api/src/adapters/postgres/migrations/` | `NNN_lower_snake.sql` | S2 (`apps/api`) |
| Desktop (SQLite) | `packages/runtime/src/migrations.ts` (`MIGRATIONS`) | `NNNN_lower_snake` | S4 (`packages/runtime`) |

Rules:

1. **Reserve before you write.** Pick the next free number in the sequence, add
   a row here, then land the migration on your branch. Never reuse a number and
   never renumber a reservation.
2. **Never edit a shipped migration.** Both runners hash the history and refuse
   a database whose applied prefix does not match. Fix forward with a new file.
3. **One feature per number.** A reservation is exclusive even if it ends up
   containing several tables.
4. **Reservations are not claims of work.** A row here means the number is held;
   the feature is not done until its owner records the gates in
   `docs/PROGRESS.md`.
5. Migrations add tables/columns only. No `DROP`, no `TRUNCATE`, no rewriting
   shipped rows.

## Applied today

- Control plane: `001_init.sql`, `002_account_profile_name.sql`,
  `003_pairing_codes.sql`, `005_approval_links.sql` (A1; `004` is still reserved
  for F1 — see the ordering note under the reservations).
- Desktop: `0001_initial`, `0002_task_progress_index`,
  `0003_automation_tables`, `0004_automation_templates`,
  `0005_durable_approvals`, `0006_budgets`, `0007_audit_and_progress`,
  `0008_triggers_and_delegation`, `0009_notifications`.

## Reservations

### Control plane (next free after these: `006`)

| Tag | Number | File | Feature | Feature flag | Owner | State |
|---|---|---|---|---|---|---|
| **F1** | `004` | `004_feedback_waitlist.sql` | `POST /feedback` and `POST /waitlist`: feedback rows and a unique waitlist entry per address | `feedback`, `waitlist` | S2 (contract: C0) | reserved |
| **A1** | `005` | `005_approval_links.sql` | Approval-link relay: single-use links, queued signed decisions, email settings and an audit trail | `approval-link-relay` | C1 | applied |

A1 landed `005` before F1 landed `004`. The Postgres runner refuses a new file
that sorts before an applied one (no back-filling), so in any database where
`005_approval_links.sql` has already run, F1 must take the next free number
(`006`) instead of adding `004`; where `004` lands first, nothing changes. This
is a landing-order note, not a renumbering of either reservation.

F1 and A1 are contract reservations from `packages/contracts`; no `.sql` file is
added by that branch. The OpenAPI is in `packages/contracts/openapi/api.yaml`
(`/feedback`, `/waitlist`, `/approval-links`, `/approval-links/{linkId}`,
`/approval-links/{linkId}/decisions`, `/approval-decisions`). The relay design,
including its threat model and the shipped email flow, is
`apps/api/docs/APPROVAL-RELAY.md`.

### Desktop (next free after these: `0013`)

| Tag | Number | Name | Feature | Feature flag | Owner | State |
|---|---|---|---|---|---|---|
| **R1** | `0010` | `0010_runbook_catalog` | Runbook catalog: reusable, versioned runbooks and their ordered steps (`RunbookCatalogPort`) | `runbook-catalog` | S4 (contract: C0) | reserved |
| **M1** | `0011` | `0011_memory` | Scoped persistent memory (`MemoryPort`), superseding the generic `automation_memory` shape where needed | `memory` | S4 (contract: C0) | reserved |
| **P1** | `0012` | `0012_ports` | Port bookkeeping for connectors and driver sessions (`ConnectorPort`, `BrowserDriverPort`, `ComputerDriverPort`); transcription keeps no audio and needs no table | `connectors`, `browser-driver`, `computer-driver` | S4 (contract: C0) | reserved |

The port contracts are in `packages/contracts/src/ports/{runbook,connectors,memory,browser-driver,computer-driver,transcription}.ts`
with in-memory doubles in `src/mocks/`. `TranscriptionPort` is intentionally
stateless: audio is passed in memory and never stored.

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
