# Contract requests

`packages/contracts` is frozen and owned by S0. Use this file to request a change:
append a new entry at the bottom, keep using a local mock until S0 lands it, and do not
edit the package yourself.

Template:

```md
## <short title>

- **Requested by:** <session id, e.g. S5>
- **Date:** <YYYY-MM-DD>
- **Contract:** <port / type / OpenAPI operation / table name>
- **Change:** <what should be added, changed or removed>
- **Why:** <the concrete blocker this unblocks>
- **Current workaround:** <mock or local type you are using meanwhile>
- **Breaking?** <yes/no, and who else is affected>
```

---

## Add `sessions` to `POSTGRES_TABLES`

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** `POSTGRES_TABLES` in `packages/contracts/src/db/table-names.ts`
- **Change:** add `sessions` (server-side auth sessions) to the list.
- **Why:** `POST /logout` must invalidate exactly the current session. Access
  tokens are session-bound, so the server needs a session row (account, refresh
  token hash, expiry, revoked-at). Revoking every token for an account on logout
  would sign the user out of every device — not what the contract says.
- **Current workaround:** the table is created by
  `apps/api/src/adapters/postgres/migrations/001_init.sql` as `sessions`; no
  duplicate or temporary name is used, so landing the contract change is a
  one-line edit for S0.
- **Breaking?** No. Additive to a constant table list; no existing table is renamed.
- **Status:** landed in `b0a3069` (`POSTGRES_TABLES` now lists `sessions`). The
  schema already used that name, so nothing changed in `apps/api`.

## `AuthSession`: pairing code for the device flow

- **Requested by:** S2
- **Date:** 2026-11-04
- **Contract:** OpenAPI `AuthSession` (or a new `POST /device/pairing-code` operation)
- **Change:** add optional `pairingCode` (`string`) and `pairingCodeExpiresAt`
  (`int64`, epoch ms) to `AuthSession`; alternatively add an authenticated
  operation that mints a short-lived pairing code.
- **Why:** `POST /device/pair` requires `PairRequest.code`, but nothing in the
  contract issues that code. The endpoint is bearer-authenticated, so the code is
  generated right after sign-in/login and exchanged by the desktop.
- **Current workaround:** `POST /account/signup` and `POST /account/login` return
  the two extra fields (OpenAPI 3.1 allows additional properties). They are HMAC
  signed, account-bound and expire after 10 minutes; only a code matching the
  bearer account is accepted.
- **Breaking?** No. Additive optional fields; no client is required to read them.
- **Status:** landed in `b0a3069` as a separate operation — `POST
  /devices/pairing-codes` returning `PairingCode { code, expiresAt }` — instead of
  extra `AuthSession` fields. `apps/api` still returns the two `AuthSession`
  fields and does not serve the new path yet; implementing it needs single-use
  state (a code column, since `POSTGRES_TABLES` has no pairing-code table) and is
  the next S2 task. Clients should use `POST /devices/pairing-codes`.

---
