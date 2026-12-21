-- "Forgot password?" asks: one open request per person. Seeing the list confers nothing;
-- only the owner (anyone) or a supervisor (crew and crew leads) can set a new password.
CREATE TABLE password_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
);

CREATE TRIGGER password_request_added AFTER INSERT ON password_requests
BEGIN
  UPDATE meta SET v = v + 1 WHERE k = 'rev';
END;
CREATE TRIGGER password_request_removed AFTER DELETE ON password_requests
BEGIN
  UPDATE meta SET v = v + 1 WHERE k = 'rev';
END;
