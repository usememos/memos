-- memo_reminder
CREATE TABLE IF NOT EXISTS `memo_reminder` (
  `id`                  INT          NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `memo_id`             INT          NOT NULL UNIQUE,
  `creator_id`          INT          NOT NULL,
  `remind_ts`           BIGINT       NOT NULL,
  `timezone`            VARCHAR(64)  NOT NULL DEFAULT 'UTC',
  `dismissed_ts`        BIGINT       DEFAULT NULL,
  `recurrence_freq`     VARCHAR(16)  NOT NULL DEFAULT '',
  `recurrence_weekdays` VARCHAR(32)  NOT NULL DEFAULT '',
  `recurrence_until_ts` BIGINT       DEFAULT NULL,
  `created_ts`          BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
  `updated_ts`          BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
  INDEX `idx_memo_reminder_creator_remind` (`creator_id`, `remind_ts`),
  FOREIGN KEY (`memo_id`) REFERENCES `memo`(`id`) ON DELETE CASCADE
);

-- memo_reminder_occurrence
CREATE TABLE IF NOT EXISTS `memo_reminder_occurrence` (
  `id`              INT         NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `reminder_id`     INT         NOT NULL,
  `occurrence_date` VARCHAR(10) NOT NULL,
  `done_ts`         BIGINT      NOT NULL DEFAULT (UNIX_TIMESTAMP()),
  UNIQUE (`reminder_id`, `occurrence_date`),
  FOREIGN KEY (`reminder_id`) REFERENCES `memo_reminder`(`id`) ON DELETE CASCADE
);