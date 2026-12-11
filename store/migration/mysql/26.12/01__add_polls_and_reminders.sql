-- Earlier builds of the polls and reminders branches created poll and poll_vote
-- with these same columns. IF NOT EXISTS keeps those tables, and the votes in
-- them: their option hashes match, so they stay attached to their polls. The
-- indexes are declared in each table, since MySQL has no CREATE INDEX IF NOT EXISTS.
-- poll binds a poll id written in a memo's ```poll block to that memo and
-- to a hash of the poll's options (polls addon).
CREATE TABLE IF NOT EXISTS `poll` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `created_ts` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `uid` VARCHAR(64) NOT NULL UNIQUE,
  `memo_id` INT NOT NULL,
  `definition_hash` CHAR(64) NOT NULL,
  KEY `idx_poll_memo_id` (`memo_id`)
);

-- poll_vote holds one row per selected option per voter (polls addon).
CREATE TABLE IF NOT EXISTS `poll_vote` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `created_ts` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `poll_uid` VARCHAR(64) NOT NULL,
  `memo_id` INT NOT NULL,
  `voter_id` INT NOT NULL,
  `option_index` INT NOT NULL,
  UNIQUE(`poll_uid`,`voter_id`,`option_index`),
  KEY `idx_poll_vote_memo_id` (`memo_id`),
  KEY `idx_poll_vote_voter_id` (`voter_id`)
);

-- memo_reminder holds the `!due(...)` time parsed from a memo's content and
-- the due time its reminder last fired for (reminders addon).
CREATE TABLE IF NOT EXISTS `memo_reminder` (
  `memo_id` INT NOT NULL PRIMARY KEY,
  `due_ts` BIGINT NOT NULL,
  `fired_ts` BIGINT DEFAULT NULL,
  KEY `idx_memo_reminder_due_ts` (`due_ts`)
);
