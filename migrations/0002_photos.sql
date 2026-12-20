-- Photos of jobs and clients. The pictures themselves live in R2 (binding PHOTOS):
-- "f/<id>" is the full picture (about 1600 px), "t/<id>" the small one for grids.
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL CHECK (owner IN ('jobs', 'clients')),
  owner_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  w INTEGER NOT NULL DEFAULT 0,
  h INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  by TEXT,
  created INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX photos_owner ON photos (owner_id);
CREATE INDEX photos_client ON photos (client_id);
CREATE INDEX photos_rev ON photos (rev);
