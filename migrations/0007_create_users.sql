-- Users who can log in to the API (docs/books-app.md, section 6.1). Written by
-- hand, not generated from models/*.yaml: the password hash must never reach
-- the API, and a model field is always exposed by GraphQL. In schema "app", so
-- it is replicated like every table there.
--
-- Written only by scripts/user-set.sh, on the primary. The API role may read
-- this table but not write it (scripts/api-role-setup.sh).
--
-- Run scripts/replication-setup.sh and scripts/api-role-setup.sh after this
-- migration. Until api-role-setup.sh has run, the default privileges give the
-- API role write access to this table.

CREATE TABLE IF NOT EXISTS app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name text NOT NULL,
  password_hash text NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
