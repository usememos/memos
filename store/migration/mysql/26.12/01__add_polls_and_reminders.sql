-- poll binds a poll id written in a memo's ```poll block to that memo and
-- to a hash of the poll's options (polls addon).
CREATE TABLE `poll` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `created_ts` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `uid` VARCHAR(64) NOT NULL UNIQUE,
  `memo_id` INT NOT NULL,
  `definition_hash` CHAR(64) NOT NULL
);

CREATE INDEX `idx_poll_memo_id` ON `poll` (`memo_id`);

-- poll_vote holds one row per selected option per voter (polls addon).
CREATE TABLE `poll_vote` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `created_ts` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `poll_uid` VARCHAR(64) NOT NULL,
  `memo_id` INT NOT NULL,
  `voter_id` INT NOT NULL,
  `option_index` INT NOT NULL,
  UNIQUE(`poll_uid`,`voter_id`,`option_index`)
);

CREATE INDEX `idx_poll_vote_memo_id` ON `poll_vote` (`memo_id`);
CREATE INDEX `idx_poll_vote_voter_id` ON `poll_vote` (`voter_id`);

-- memo_reminder holds the `!due(...)` time parsed from a memo's content and
-- the due time its reminder last fired for (reminders addon).
CREATE TABLE `memo_reminder` (
  `memo_id` INT NOT NULL PRIMARY KEY,
  `due_ts` BIGINT NOT NULL,
  `fired_ts` BIGINT DEFAULT NULL
);

CREATE INDEX `idx_memo_reminder_due_ts` ON `memo_reminder` (`due_ts`);
