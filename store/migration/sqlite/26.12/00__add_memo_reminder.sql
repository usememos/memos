-- memo_reminder
CREATE TABLE IF NOT EXISTS memo_reminder (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  memo_id             INTEGER NOT NULL UNIQUE,
  creator_id          INTEGER NOT NULL,
  remind_ts           BIGINT  NOT NULL,
  timezone            TEXT    NOT NULL DEFAULT 'UTC',
  dismissed_ts        BIGINT  DEFAULT NULL,
  recurrence_freq     TEXT    NOT NULL DEFAULT '',
  recurrence_weekdays TEXT    NOT NULL DEFAULT '',
  recurrence_until_ts BIGINT  DEFAULT NULL,
  created_ts          BIGINT  NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_ts          BIGINT  NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (memo_id) REFERENCES memo(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_memo_reminder_creator_remind ON memo_reminder(creator_id, remind_ts);

-- memo_reminder_occurrence
CREATE TABLE IF NOT EXISTS memo_reminder_occurrence (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_id     INTEGER NOT NULL,
  occurrence_date TEXT    NOT NULL,
  done_ts         BIGINT  NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (reminder_id, occurrence_date),
  FOREIGN KEY (reminder_id) REFERENCES memo_reminder(id) ON DELETE CASCADE
);