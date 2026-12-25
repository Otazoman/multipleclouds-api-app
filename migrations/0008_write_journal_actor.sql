-- The user who made a write: app.users.id of the session that sent it
-- (src/cluster.ts, PrimaryWriter). NULL for rows written before logins existed.
-- Only someone with database access can read it (docs/operations.md, "Write
-- journal"); the API does not return it.

ALTER TABLE app.write_journal ADD COLUMN IF NOT EXISTS actor uuid;
