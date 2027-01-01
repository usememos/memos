CREATE TABLE IF NOT EXISTS daily_goal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  creator_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  row_status TEXT NOT NULL CHECK (row_status IN ('NORMAL', 'ARCHIVED')) DEFAULT 'NORMAL',
  created_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_daily_goal_creator_id ON daily_goal(creator_id, row_status, sort_order, id);

CREATE TABLE IF NOT EXISTS daily_goal_completion (
  goal_id INTEGER NOT NULL,
  completed_date TEXT NOT NULL,
  completed_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  PRIMARY KEY (goal_id, completed_date),
  FOREIGN KEY (goal_id) REFERENCES daily_goal(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_daily_goal_completion_date ON daily_goal_completion(completed_date);
