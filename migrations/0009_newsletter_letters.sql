-- Letters from the founder, written on the admin page: to The Acoustica Edit's subscribers, or to
-- the VANTA beta testers. Also the one-off invitation to join The Acoustica Edit, sent to people who
-- already know us (beta testers, beta requests, account holders, launch sign-ups); only those who
-- press "Yes, add me" in it are added. Like the weekly edition, a long list goes out over several
-- days, inside the daily email allowance.
CREATE TABLE newsletter_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                      -- letter, invite
  audience TEXT NOT NULL,                  -- subscribers, beta (letters); known (the invitation)
  subject TEXT NOT NULL,
  body TEXT NOT NULL,                      -- plain text; a blank line starts a new paragraph
  button_label TEXT,
  button_url TEXT,
  status TEXT NOT NULL,                    -- sending, sent
  sent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

-- Who has had each letter, so a letter finished over several days reaches nobody twice.
CREATE TABLE newsletter_letter_sends (
  letter_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (letter_id, email)
);
CREATE INDEX newsletter_letter_sends_at ON newsletter_letter_sends (sent_at);

-- How a subscriber came: the sign-up form, or the invitation (whose link lasts 30 days, not 7).
ALTER TABLE newsletter_subscribers ADD COLUMN source TEXT;
