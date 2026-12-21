-- 1 while someone still has a password another person gave them: they must choose their own
-- before they can use anything else. Existing accounts are left as they are.
ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0;
