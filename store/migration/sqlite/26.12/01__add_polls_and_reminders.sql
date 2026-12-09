-- poll binds a poll id written in a memo's ```poll block to that memo and
-- to a hash of the poll's options (polls addon).
CREATE TABLE poll (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  uid TEXT NOT NULL UNIQUE,
  memo_id INTEGER NOT NULL,
  definition_hash TEXT NOT NULL
);

CREATE INDEX idx_poll_memo_id ON poll(memo_id);

-- poll_vote holds one row per selected option per voter (polls addon).
CREATE TABLE poll_vote (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  poll_uid TEXT NOT NULL,
  memo_id INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  option_index INTEGER NOT NULL,
  UNIQUE(poll_uid, voter_id, option_index)
);

CREATE INDEX idx_poll_vote_memo_id ON poll_vote(memo_id);
CREATE INDEX idx_poll_vote_voter_id ON poll_vote(voter_id);

-- memo_reminder holds the `!due(...)` time parsed from a memo's content and
-- the due time its reminder last fired for (reminders addon).
CREATE TABLE memo_reminder (
  memo_id INTEGER NOT NULL PRIMARY KEY,
  due_ts BIGINT NOT NULL,
  fired_ts BIGINT DEFAULT NULL
);

CREATE INDEX idx_memo_reminder_due_ts ON memo_reminder(due_ts);
