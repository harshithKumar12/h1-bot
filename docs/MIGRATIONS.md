# Migration reservations

Two independent, **forward-only** sequences:

| Sequence | Location | Shape | Owner |
|---|---|---|---|
| Control plane (Postgres) | `apps/api/src/adapters/postgres/migrations/` | `NNN_lower_snake.sql` | S2 (`apps/api`) |
| Desktop (SQLite) | `packages/runtime/src/migrations.ts` (`MIGRATIONS`) | `NNNN_lower_snake` | S4 (`packages/runtime`) |

Rules:

1. **Reserve before you write.** Pick the next free number in the sequence, add
   a row here, then land the migration on your branch. A reservation is
   **advisory**: it records intent between branches, but it is not a lock. A
   number that has not merged is renumbered at merge (see *Renumbering in
   flight* below). Never reuse a number that has shipped and never renumber one
   that is already in a database.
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
  `003_pairing_codes.sql`.
- Desktop: `0001_initial`, `0002_task_progress_index`,
  `0003_automation_tables`, `0004_automation_templates`,
  `0005_durable_approvals`, `0006_budgets`, `0007_audit_and_progress`,
  `0008_triggers_and_delegation`, `0009_notifications`, `0011_memory`.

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
| **M1** | `0011` | `0011_memory` | Scoped persistent memory (`MemoryPort`), superseding the generic `automation_memory` shape where needed | `memory` | S4 (contract: C0) | landed (S11) |
| **P1** | `0012` | `0012_ports` | Port bookkeeping for connectors and driver sessions (`ConnectorPort`, `BrowserDriverPort`, `ComputerDriverPort`); transcription keeps no audio and needs no table | `connectors`, `browser-driver`, `computer-driver` | S4 (contract: C0) | reserved |

The port contracts are in `packages/contracts/src/ports/{runbook,connectors,memory,browser-driver,computer-driver,transcription}.ts`
with in-memory doubles in `src/mocks/`. `TranscriptionPort` is intentionally
stateless: audio is passed in memory and never stored.

**Ordering note.** M1 (`0011_memory`) landed before R1 (`0010_runbook_catalog`),
so the applied array records it directly after `0009_notifications`.

The check is an exact-prefix check, not a numeric sort. It lives in
`packages/runtime/src/sqlite/database.ts`, in the private method
`RuntimeDatabase.migrate()`. Its own comment states the rule:

> `// Forward-only + tamper check: recorded history must be an exact prefix.`

It walks `applied[index]` against `this.migrations[index]` and compares names
position by position. Appending a number out of order therefore fails at the
first position where the two differ, and the app refuses to open the database:

> `Migration history mismatch at position ${index}: database has ${actual.name}, code expects ${expected.name}`

raised as `FatalError` with code `migration_mismatch`. (Checksums are compared
in the same loop; a changed body raises `migration_checksum_mismatch`.
`RuntimeDatabase.verify()` reports the same fact without throwing as
`migration order mismatch at ${index}: ${actual.name} != ${expected.name}`.)

So a database that already applied `0011_memory` can never accept `0010`
afterwards: R1 must take the next free number, update this table to reflect the
renumbering, and only then land its SQL.

## Renumbering in flight

Two branches cannot both hold consecutive numbers. Reservations are advisory
only, so the rule is mechanical:

- A number reserved but **not merged** is renumbered at merge to the next free
  number in the target sequence, and the table above is updated in the same
  commit.
- A number that is **already in a database** (shipped, or applied by any branch
  that has merged) is never renumbered, never reused and never reordered. The
  exact-prefix check above makes a renumber after that point unrecoverable for
  existing installs.
- Because the check compares names by position, landing a gap-filling number
  later is not possible either. Renumber forward; do not backfill.

The safe habit: when a reservation's merge is imminent, re-read this file on the
target branch and take the number that is actually free at that moment.

### FB7 browser control: no number consumed (2026-11-15)

FB7 implements `BrowserDriverPort`, but it adds **no SQL and takes no migration
number**. A browser session is a process plus an ephemeral take-over lease and a
transient live frame; the only durable artifact is the profile directory
(`<dataDir>/browser-profiles/<bot-id>/`), which is not a database row. Desktop
`0012` (P1) therefore remains a **reservation only** and is still free to claim
for the connector/driver bookkeeping the contract describes.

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
