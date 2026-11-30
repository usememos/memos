ALTER TABLE `memo`
  ADD COLUMN `edit_session_hash` VARCHAR(64) NOT NULL DEFAULT '',
  ADD COLUMN `edit_session_expires_ts` BIGINT NOT NULL DEFAULT 0;
