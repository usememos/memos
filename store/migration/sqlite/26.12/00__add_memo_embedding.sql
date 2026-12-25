CREATE TABLE IF NOT EXISTS memo_embedding (
  memo_id         INTEGER NOT NULL PRIMARY KEY,
  model           TEXT    NOT NULL,
  content_hash    TEXT    NOT NULL,
  embedding       BLOB    NOT NULL,
  memo_updated_ts BIGINT  NOT NULL
);
