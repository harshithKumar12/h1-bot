-- 004_feedback_waitlist.sql
-- Feedback messages and the launch waitlist (S11). Reserved in docs/MIGRATIONS.md.
-- Both tables are append-only from the public endpoints; the waitlist email is
-- unique and stored already normalised (trimmed, lower-cased) so dedupe is a
-- database rule, not a client convention. Removing an address deletes the row.
-- Forward-only: never edit this file after it has been applied.

CREATE TABLE feedback (
  id          text PRIMARY KEY,
  category    text NOT NULL,
  message     text NOT NULL,
  email       text,
  app_version text,
  created_at  bigint NOT NULL
);

CREATE INDEX feedback_created_at_idx ON feedback (created_at DESC);

CREATE TABLE waitlist (
  id         text PRIMARY KEY,
  email      text NOT NULL,
  note       text,
  created_at bigint NOT NULL
);

CREATE UNIQUE INDEX waitlist_email_key ON waitlist (email);
CREATE INDEX waitlist_created_at_idx ON waitlist (created_at DESC);
