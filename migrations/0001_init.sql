-- tree-app database. Every synced table has `rev` (bumped on each change, so
-- devices only download what changed) and `deleted` (soft delete, so deletions
-- reach other devices too).

CREATE TABLE meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT INTO meta (k, v) VALUES ('rev', 0), ('job_no', 1000), ('inv_no', 1000);

CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'supervisor', 'crew')),
  phone TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  pass TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE throttle (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE crews (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  members TEXT NOT NULL DEFAULT '[]',
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  created INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE places (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  zip TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  notes TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX places_client ON places (client_id);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  no TEXT NOT NULL DEFAULT '',
  client_id TEXT NOT NULL,
  place_id TEXT,
  service_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'request'
    CHECK (status IN ('request', 'estimate', 'scheduled', 'in_progress', 'done', 'canceled')),
  items TEXT NOT NULL DEFAULT '[]',
  tax REAL NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  date TEXT,
  time TEXT,
  hours REAL NOT NULL DEFAULT 0,
  people TEXT NOT NULL DEFAULT '[]',
  est_sent TEXT,
  done TEXT,
  created INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX jobs_client ON jobs (client_id);
CREATE INDEX jobs_date ON jobs (date);

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  no TEXT NOT NULL DEFAULT '',
  job_id TEXT,
  client_id TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',
  tax REAL NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  issued TEXT NOT NULL,
  due TEXT,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'void')),
  paid TEXT,
  paid_how TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX invoices_client ON invoices (client_id);
CREATE INDEX invoices_job ON invoices (job_id);

CREATE TABLE times (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  start INTEGER NOT NULL,
  end INTEGER,
  note TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX times_user ON times (user_id, start);

CREATE INDEX users_rev ON users (rev);
CREATE INDEX services_rev ON services (rev);
CREATE INDEX crews_rev ON crews (rev);
CREATE INDEX clients_rev ON clients (rev);
CREATE INDEX places_rev ON places (rev);
CREATE INDEX jobs_rev ON jobs (rev);
CREATE INDEX invoices_rev ON invoices (rev);
CREATE INDEX times_rev ON times (rev);
