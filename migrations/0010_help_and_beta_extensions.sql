-- The help form (/help, and on the account page): problems and questions from customers and
-- testers. Each is saved here for the admin page and emailed to the team, who reply by email.
CREATE TABLE help_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  user_id TEXT,                            -- set when they were signed in
  topic TEXT NOT NULL,                     -- A problem, A question, Something else
  product TEXT,                            -- what it's about: VANTA, Pixel Forge, my account, an order…
  message TEXT NOT NULL,
  page TEXT,                               -- where the form was opened from
  status TEXT NOT NULL DEFAULT 'open',     -- open, done
  done_at INTEGER
);
CREATE INDEX help_requests_status ON help_requests (status, created_at);

-- When a beta key ends, the tester is emailed once (licences.ended_notice_at) and asked whether
-- they'd like to keep testing. Saying yes (from that email, their account page or the plugin)
-- makes a request here; the owner picks a new end date on the admin page.
CREATE TABLE beta_extensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  email TEXT NOT NULL,
  note TEXT,                               -- anything they wrote with it
  status TEXT NOT NULL DEFAULT 'pending',  -- pending, approved, declined
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  new_expires TEXT                         -- YYYY-MM-DD, once approved
);
CREATE UNIQUE INDEX beta_extensions_open ON beta_extensions (key) WHERE status = 'pending';

ALTER TABLE licences ADD COLUMN ended_notice_at INTEGER;
