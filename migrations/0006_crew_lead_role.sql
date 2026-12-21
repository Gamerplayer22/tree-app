-- Allow the "crew lead" role. SQLite can't change a CHECK in place, so the users
-- table is rebuilt with the same columns and data (no other table references it).
CREATE TABLE users_new (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'supervisor', 'lead', 'crew')),
  phone TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  pass TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
INSERT INTO users_new (id, username, name, role, phone, color, pass, active, rev, deleted)
  SELECT id, username, name, role, phone, color, pass, active, rev, deleted FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE INDEX users_rev ON users (rev);
