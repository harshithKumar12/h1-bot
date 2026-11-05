-- 001_init.sql
-- Control-plane schema (control plane = accounts, licensing, billing).
-- Forward-only: never edit this file after it has been applied.
--
-- Table names follow packages/contracts/src/db/table-names.ts. `sessions` is a
-- local addition (logout must invalidate a single session); see
-- docs/CONTRACT-REQUESTS.md.

CREATE TABLE accounts (
  id            text PRIMARY KEY,
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    bigint NOT NULL,
  updated_at    bigint NOT NULL
);

CREATE UNIQUE INDEX accounts_email_key ON accounts (email);

CREATE TABLE sessions (
  id                 text PRIMARY KEY,
  account_id         text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL,
  created_at         bigint NOT NULL,
  expires_at         bigint NOT NULL,
  revoked_at         bigint
);

CREATE UNIQUE INDEX sessions_refresh_token_hash_key ON sessions (refresh_token_hash);
CREATE INDEX sessions_account_id_idx ON sessions (account_id);

CREATE TABLE devices (
  id           text PRIMARY KEY,
  account_id   text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name         text NOT NULL,
  platform     text CHECK (platform IN ('windows', 'macos', 'linux')),
  created_at   bigint NOT NULL,
  last_seen_at bigint,
  revoked_at   bigint
);

CREATE INDEX devices_account_id_idx ON devices (account_id);
CREATE UNIQUE INDEX devices_active_name_key ON devices (account_id, lower(name)) WHERE revoked_at IS NULL;

CREATE TABLE entitlements (
  account_id     text PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  plan           text NOT NULL CHECK (plan IN ('trial', 'free', 'monthly', 'yearly')),
  status         text NOT NULL CHECK (status IN ('trial', 'active', 'expired', 'cancelled')),
  bots_used      integer NOT NULL DEFAULT 0 CHECK (bots_used >= 0),
  trial_ends_at  bigint,
  period_ends_at bigint,
  updated_at     bigint NOT NULL
);

CREATE TABLE subscriptions (
  id                       text PRIMARY KEY,
  account_id               text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  plan                     text NOT NULL CHECK (plan IN ('monthly', 'yearly')),
  status                   text NOT NULL CHECK (status IN ('active', 'cancelled', 'expired')),
  provider                 text NOT NULL,
  provider_subscription_id text NOT NULL,
  current_period_end       bigint NOT NULL,
  created_at               bigint NOT NULL,
  updated_at               bigint NOT NULL
);

CREATE UNIQUE INDEX subscriptions_provider_key ON subscriptions (provider, provider_subscription_id);
CREATE INDEX subscriptions_account_id_idx ON subscriptions (account_id);

-- Idempotency ledger for billing webhooks: (provider, event_id) is the key.
CREATE TABLE webhook_events (
  provider    text NOT NULL,
  event_id    text NOT NULL,
  type        text NOT NULL,
  received_at bigint NOT NULL,
  PRIMARY KEY (provider, event_id)
);
