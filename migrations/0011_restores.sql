-- Before a backup is restored, everything it replaces is copied here, in the same transaction.
-- One line per record, so a restore can be undone. Accounts and passwords aren't part of it:
-- a restore never changes them.
CREATE TABLE restores (
  id TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  by TEXT NOT NULL,
  source TEXT NOT NULL,           -- 'backup', 'undo' or 'redo' (an undo of an undo)
  exported TEXT,                  -- when the restored backup was made
  counts TEXT NOT NULL,           -- records in use just before, per table
  added TEXT NOT NULL DEFAULT '[]' -- people it added (switched off), so undoing removes them again
);
CREATE TABLE restore_rows (
  restore_id TEXT NOT NULL,
  t TEXT NOT NULL,
  id TEXT NOT NULL,
  row TEXT NOT NULL,
  PRIMARY KEY (restore_id, t, id)
);
