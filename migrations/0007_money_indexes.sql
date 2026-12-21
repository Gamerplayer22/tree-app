-- Sync asks every table for rows changed since the device's last revision.
-- Expenses and payment entries had no index on rev, so each sync scanned them whole.
CREATE INDEX IF NOT EXISTS expenses_rev ON expenses (rev);
CREATE INDEX IF NOT EXISTS receipts_rev ON receipts (rev);
