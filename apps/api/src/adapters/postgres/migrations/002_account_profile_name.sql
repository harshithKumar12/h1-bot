-- 002_account_profile_name.sql
-- GET /account returns an AccountProfile with a display name, but sign-up only
-- receives email and password. The column therefore starts empty and PATCH
-- /account fills it in.
-- Forward-only: never edit this file after it has been applied.

ALTER TABLE accounts ADD COLUMN name text NOT NULL DEFAULT '';
