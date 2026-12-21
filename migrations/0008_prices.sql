-- Price list: what the company charges, e.g. "EAB injection, $9 per inch (DBH), $150 minimum".
-- price and min are cents per unit. The office picks from it when pricing a job.
CREATE TABLE prices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'each',
  price INTEGER NOT NULL DEFAULT 0,
  min INTEGER NOT NULL DEFAULT 0,
  service_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX prices_rev ON prices (rev);
