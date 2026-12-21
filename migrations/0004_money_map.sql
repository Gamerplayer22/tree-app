-- Invoice totals and transaction amounts are integer cents.
ALTER TABLE invoices ADD COLUMN kind TEXT NOT NULL DEFAULT 'final';
ALTER TABLE invoices ADD COLUMN source_tax INTEGER;
ALTER TABLE invoices ADD COLUMN ledger_paid INTEGER NOT NULL DEFAULT 0;

CREATE TABLE expenses (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL, amount INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
);

-- Imported CanopyPin transactions only. Tree App's own mark-paid action
-- supplies any remaining settlement on the recorded payment date.
CREATE TABLE receipts (
  id TEXT PRIMARY KEY, invoice_id TEXT, client_id TEXT, date TEXT,
  amount INTEGER NOT NULL, fee INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'payment',
  reference TEXT NOT NULL DEFAULT '', rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX receipts_invoice ON receipts(invoice_id);
