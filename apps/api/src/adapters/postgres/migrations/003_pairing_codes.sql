-- 003_pairing_codes.sql
-- One-time pairing codes for the desktop device flow.
-- Only an HMAC hash of the code is stored; the code itself never reaches the
-- database or the logs. `used_at` also records invalidation by a newer code.
-- The table name is not yet in POSTGRES_TABLES; see docs/CONTRACT-REQUESTS.md.
-- Forward-only: never edit this file after it has been applied.

CREATE TABLE pairing_codes (
  id         text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  used_at    bigint
);

CREATE UNIQUE INDEX pairing_codes_code_hash_key ON pairing_codes (code_hash);
CREATE INDEX pairing_codes_account_id_idx ON pairing_codes (account_id);
