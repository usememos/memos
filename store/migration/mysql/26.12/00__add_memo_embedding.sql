CREATE TABLE IF NOT EXISTS `memo_embedding` (
  `memo_id`         INT        NOT NULL PRIMARY KEY,
  `model`           TEXT       NOT NULL,
  `content_hash`    CHAR(64)   NOT NULL,
  `embedding`       MEDIUMBLOB NOT NULL,
  `memo_updated_ts` BIGINT     NOT NULL
);
