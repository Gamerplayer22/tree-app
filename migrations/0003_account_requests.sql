-- Unverified names only. These rows confer no access and never enter the team roster.
CREATE TABLE account_requests (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(first_name COLLATE NOCASE, last_name COLLATE NOCASE)
);

CREATE TRIGGER account_request_added AFTER INSERT ON account_requests
BEGIN
  UPDATE meta SET v = v + 1 WHERE k = 'rev';
END;
CREATE TRIGGER account_request_removed AFTER DELETE ON account_requests
BEGIN
  UPDATE meta SET v = v + 1 WHERE k = 'rev';
END;
