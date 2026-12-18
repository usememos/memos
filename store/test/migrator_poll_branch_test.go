package test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/store"
)

// earlierPollBranchSchema is what the earlier polls and reminders branches
// created: poll and poll_vote with the columns this release uses, and two
// reminder columns on memo that this release does not read.
var earlierPollBranchSchema = map[string][]string{
	"sqlite": {
		`CREATE TABLE poll (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  uid TEXT NOT NULL UNIQUE,
  memo_id INTEGER NOT NULL,
  definition_hash TEXT NOT NULL
)`,
		`CREATE INDEX idx_poll_memo_id ON poll(memo_id)`,
		`CREATE TABLE poll_vote (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_ts BIGINT NOT NULL DEFAULT (strftime('%s', 'now')),
  poll_uid TEXT NOT NULL,
  memo_id INTEGER NOT NULL,
  option_index INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  UNIQUE(poll_uid, voter_id, option_index)
)`,
		`CREATE INDEX idx_poll_vote_poll_uid ON poll_vote(poll_uid)`,
		`CREATE INDEX idx_poll_vote_memo_id ON poll_vote(memo_id)`,
		`ALTER TABLE memo ADD COLUMN due_time BIGINT DEFAULT NULL`,
		`ALTER TABLE memo ADD COLUMN reminder_triggered INTEGER NOT NULL DEFAULT 0`,
	},
	"postgres": {
		`CREATE TABLE poll (
  id SERIAL PRIMARY KEY,
  created_ts BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()),
  uid TEXT NOT NULL UNIQUE,
  memo_id INTEGER NOT NULL,
  definition_hash TEXT NOT NULL
)`,
		`CREATE INDEX idx_poll_memo_id ON poll(memo_id)`,
		`CREATE TABLE poll_vote (
  id SERIAL PRIMARY KEY,
  created_ts BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()),
  poll_uid TEXT NOT NULL,
  memo_id INTEGER NOT NULL,
  option_index INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  UNIQUE(poll_uid, voter_id, option_index)
)`,
		`CREATE INDEX idx_poll_vote_poll_uid ON poll_vote(poll_uid)`,
		`CREATE INDEX idx_poll_vote_memo_id ON poll_vote(memo_id)`,
		`ALTER TABLE memo ADD COLUMN due_time BIGINT DEFAULT NULL`,
		`ALTER TABLE memo ADD COLUMN reminder_triggered BOOLEAN NOT NULL DEFAULT FALSE`,
	},
	"mysql": {
		"CREATE TABLE `poll` (\n" +
			"  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,\n" +
			"  `created_ts` BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP()),\n" +
			"  `uid` VARCHAR(256) NOT NULL UNIQUE,\n" +
			"  `memo_id` INT NOT NULL,\n" +
			"  `definition_hash` VARCHAR(256) NOT NULL,\n" +
			"  KEY `idx_poll_memo_id` (`memo_id`)\n)",
		"CREATE TABLE `poll_vote` (\n" +
			"  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,\n" +
			"  `created_ts` BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP()),\n" +
			"  `poll_uid` VARCHAR(256) NOT NULL,\n" +
			"  `memo_id` INT NOT NULL,\n" +
			"  `option_index` INT NOT NULL,\n" +
			"  `voter_id` INT NOT NULL,\n" +
			"  UNIQUE(`poll_uid`, `voter_id`, `option_index`),\n" +
			"  KEY `idx_poll_vote_poll_uid` (`poll_uid`),\n" +
			"  KEY `idx_poll_vote_memo_id` (`memo_id`)\n)",
		"ALTER TABLE `memo` ADD COLUMN `due_time` BIGINT DEFAULT NULL",
		"ALTER TABLE `memo` ADD COLUMN `reminder_triggered` BOOLEAN NOT NULL DEFAULT FALSE",
	},
}

// TestMigrationKeepsEarlierPollBranchVotes upgrades a database that an earlier
// polls and reminders build already gave poll tables: the upgrade must not fail
// on the existing tables, and the votes in them must stay attached to their poll.
func TestMigrationKeepsEarlierPollBranchVotes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	t.Cleanup(func() { require.NoError(t, ts.Close()) })
	db := ts.GetDriver().GetDB()
	user, err := createTestingHostUser(ctx, ts)
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{UID: "earlier-poll", CreatorID: user.ID, Content: "poll", Visibility: store.Private})
	require.NoError(t, err)

	// Rebuild the earlier branch's schema in place of this release's tables.
	for _, table := range []string{"poll_vote", "poll", "memo_reminder"} {
		_, err = db.ExecContext(ctx, "DROP TABLE "+table)
		require.NoError(t, err)
	}
	for _, statement := range earlierPollBranchSchema[getDriverFromEnv()] {
		_, err = db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}
	const uid = "0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f"
	const hash = "0000000000000000000000000000000000000000000000000000000000000001"
	_, err = db.ExecContext(ctx, "INSERT INTO poll (uid, memo_id, definition_hash) VALUES ('"+uid+"', "+fmt.Sprint(memo.ID)+", '"+hash+"')")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "INSERT INTO poll_vote (poll_uid, memo_id, option_index, voter_id) VALUES ('"+uid+"', "+fmt.Sprint(memo.ID)+", 1, "+fmt.Sprint(user.ID)+")")
	require.NoError(t, err)
	setSchemaVersion(ctx, t, ts, "26.12.1")

	require.NoError(t, ts.Migrate(ctx))
	require.NoError(t, ts.Migrate(ctx), "a completed upgrade can restart")

	poll, err := ts.EnsurePollBinding(ctx, uid, memo.ID, hash)
	require.NoError(t, err)
	require.Equal(t, memo.ID, poll.MemoID)
	votes, err := ts.ListPollVotes(ctx, uid)
	require.NoError(t, err)
	require.Len(t, votes, 1, "the earlier branch's vote survives the upgrade")
	require.Equal(t, int32(1), votes[0].OptionIndex)
	require.Equal(t, user.ID, votes[0].VoterID)

	// The reminder table is new, and memos still save with the earlier branch's extra columns.
	due := int64(1_900_000_000)
	require.NoError(t, ts.SetMemoDueTime(ctx, memo.ID, memo.Content, &due))
	_, err = ts.CreateMemo(ctx, &store.Memo{UID: "after-upgrade", CreatorID: user.ID, Content: "still saves", Visibility: store.Private})
	require.NoError(t, err)
}
