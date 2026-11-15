-- 005_approval_links.sql
-- Approval-link relay (A1). The relay carries a redacted summary out and a
-- relay-signed decision back; it is never an approval authority.
--
-- Only a SHA-256 hash of the single-use link secret is stored. The capability
-- is an opaque MAC minted by the desktop: the relay stores and echoes it but
-- cannot verify or mint one. Audit rows never carry a token or a body.
-- Table names are not in POSTGRES_TABLES; see docs/CONTRACT-REQUESTS.md.
-- Forward-only: never edit this file after it has been applied.

CREATE TABLE approval_links (
  id           text PRIMARY KEY,
  account_id   text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  install_id   text NOT NULL,
  request_id   text NOT NULL,
  device_id    text NOT NULL,
  token_hash   text NOT NULL,
  capability   text NOT NULL,
  args_hash    text NOT NULL,
  title        text NOT NULL,
  body         text NOT NULL,
  tool         text,
  key_args     jsonb,
  risk_summary text,
  recipient    text,
  status       text NOT NULL,
  created_at   bigint NOT NULL,
  expires_at   bigint NOT NULL,
  decided_at   bigint,
  decided_by   text
);

CREATE UNIQUE INDEX approval_links_install_request_key ON approval_links (install_id, request_id);
CREATE UNIQUE INDEX approval_links_token_hash_key ON approval_links (token_hash);
CREATE INDEX approval_links_account_id_idx ON approval_links (account_id);

CREATE TABLE approval_decisions (
  id           text PRIMARY KEY,
  link_id      text NOT NULL REFERENCES approval_links (id) ON DELETE CASCADE,
  account_id   text NOT NULL,
  install_id   text NOT NULL,
  request_id   text NOT NULL,
  envelope     jsonb NOT NULL,
  nonce        text NOT NULL,
  created_at   bigint NOT NULL,
  delivered_at bigint
);

-- One decision per link: the second insert loses, so a replayed POST cannot
-- overwrite an earlier answer.
CREATE UNIQUE INDEX approval_decisions_link_id_key ON approval_decisions (link_id);
CREATE INDEX approval_decisions_pending_idx ON approval_decisions (install_id, account_id, delivered_at);

CREATE TABLE approval_audit_events (
  id         text PRIMARY KEY,
  link_id    text,
  account_id text NOT NULL,
  event      text NOT NULL,
  at         bigint NOT NULL,
  detail     jsonb
);

CREATE INDEX approval_audit_events_account_id_idx ON approval_audit_events (account_id, at);

CREATE TABLE approval_email_settings (
  account_id text PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  address    text NOT NULL,
  channel    text NOT NULL,
  updated_at bigint NOT NULL
);
