# Migration numbers

Postgres migrations live in `apps/api/src/adapters/postgres/migrations/` and are
forward-only (`NNN_name.sql`, applied in id order, checksummed, never edited after
use). Reserve the next number here before opening a pull request so two sessions
cannot pick the same one.

| Number | File | Owner | Status | Notes |
|---|---|---|---|---|
| 001 | `001_init.sql` | S2 | applied | Accounts, sessions, devices, entitlements, subscriptions, webhook events |
| 002 | `002_account_profile_name.sql` | S2 | applied | Adds `accounts.name` |
| 003 | `003_pairing_codes.sql` | S2 | applied | One-time device pairing codes |
| 004 | `004_feedback_waitlist.sql` | S11 | reserved | Feedback messages and the deduped waitlist |

## Reserving a number

1. Pick the next free number and add a row above with your session id.
2. Use exactly that number in `apps/api/src/adapters/postgres/migrations/`.
3. Do not renumber or edit a file that has shipped; add the next number instead.
