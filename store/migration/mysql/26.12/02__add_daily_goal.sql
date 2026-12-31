CREATE TABLE IF NOT EXISTS `daily_goal` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `uid` VARCHAR(256) NOT NULL UNIQUE,
  `creator_id` INT NOT NULL,
  `title` TEXT NOT NULL,
  `sort_order` INT NOT NULL DEFAULT 0,
  `row_status` VARCHAR(256) NOT NULL DEFAULT 'NORMAL',
  `created_ts` BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP()),
  `updated_ts` BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP())
);

CREATE INDEX `idx_daily_goal_creator_id` ON `daily_goal`(`creator_id`, `row_status`, `sort_order`, `id`);

CREATE TABLE IF NOT EXISTS `daily_goal_completion` (
  `goal_id` INT NOT NULL,
  `completed_date` VARCHAR(10) NOT NULL,
  `completed_ts` BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP()),
  PRIMARY KEY (`goal_id`, `completed_date`),
  FOREIGN KEY (`goal_id`) REFERENCES `daily_goal`(`id`) ON DELETE CASCADE
);

CREATE INDEX `idx_daily_goal_completion_date` ON `daily_goal_completion`(`completed_date`);
