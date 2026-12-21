-- Changes made to an invoice after it was paid: when, who, why, and the total before and after.
-- A list added to by the server only; shown to the office, never printed.
ALTER TABLE invoices ADD COLUMN edits TEXT NOT NULL DEFAULT '[]';
