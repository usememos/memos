package postgres

import (
	"context"
	"database/sql"

	"github.com/pkg/errors"

	"github.com/usememos/memos/store"
)

// EnsurePollBinding creates or checks the binding of a poll id to its memo in
// one transaction; see store.EnsurePollBinding.
func (d *DB) EnsurePollBinding(ctx context.Context, uid string, memoID int32, definitionHash string) (*store.Poll, error) {
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, errors.Wrap(err, "failed to begin poll binding transaction")
	}
	defer func() { _ = tx.Rollback() }()

	// A concurrent first use of the same id inserts nothing here and is read below.
	if _, err := tx.ExecContext(ctx, `INSERT INTO poll (uid, memo_id, definition_hash) VALUES ($1, $2, $3) ON CONFLICT (uid) DO NOTHING`, uid, memoID, definitionHash); err != nil {
		return nil, errors.Wrap(err, "failed to create poll binding")
	}
	poll := &store.Poll{}
	if err := tx.QueryRowContext(ctx, `SELECT id, uid, memo_id, definition_hash FROM poll WHERE uid = $1 FOR UPDATE`, uid).Scan(
		&poll.ID, &poll.UID, &poll.MemoID, &poll.DefinitionHash,
	); err != nil {
		return nil, errors.Wrap(err, "failed to read poll binding")
	}
	if poll.MemoID != memoID {
		return nil, store.ErrPollMemoMismatch
	}
	if poll.DefinitionHash != definitionHash {
		if _, err := tx.ExecContext(ctx, `DELETE FROM poll_vote WHERE poll_uid = $1`, uid); err != nil {
			return nil, errors.Wrap(err, "failed to clear votes of a changed poll")
		}
		if _, err := tx.ExecContext(ctx, `UPDATE poll SET definition_hash = $1 WHERE uid = $2`, definitionHash, uid); err != nil {
			return nil, errors.Wrap(err, "failed to update poll definition")
		}
		poll.DefinitionHash = definitionHash
	}
	if err := tx.Commit(); err != nil {
		return nil, errors.Wrap(err, "failed to commit poll binding")
	}
	return poll, nil
}

// ListPollVotes lists every vote on a poll, in the order they were cast.
func (d *DB) ListPollVotes(ctx context.Context, uid string) ([]*store.PollVote, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT poll_uid, memo_id, voter_id, option_index FROM poll_vote WHERE poll_uid = $1 ORDER BY id ASC`, uid)
	if err != nil {
		return nil, errors.Wrap(err, "failed to list poll votes")
	}
	defer rows.Close()
	votes := []*store.PollVote{}
	for rows.Next() {
		vote := &store.PollVote{}
		if err := rows.Scan(&vote.PollUID, &vote.MemoID, &vote.VoterID, &vote.OptionIndex); err != nil {
			return nil, errors.Wrap(err, "failed to scan poll vote")
		}
		votes = append(votes, vote)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, "failed to iterate poll votes")
	}
	return votes, nil
}

// SetPollVotes replaces one voter's selections on a poll in one transaction.
func (d *DB) SetPollVotes(ctx context.Context, uid string, memoID, voterID int32, definitionHash string, optionIndexes []int32) error {
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return errors.Wrap(err, "failed to begin poll vote transaction")
	}
	defer func() { _ = tx.Rollback() }()
	// Lock the binding, as EnsurePollBinding does, so a change of options
	// cannot land between this check and the votes.
	var current string
	if err := tx.QueryRowContext(ctx, `SELECT definition_hash FROM poll WHERE uid = $1 AND memo_id = $2 FOR UPDATE`, uid, memoID).Scan(&current); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return store.ErrPollDefinitionChanged
		}
		return errors.Wrap(err, "failed to lock poll binding")
	}
	if current != definitionHash {
		return store.ErrPollDefinitionChanged
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM poll_vote WHERE poll_uid = $1 AND voter_id = $2`, uid, voterID); err != nil {
		return errors.Wrap(err, "failed to clear poll votes")
	}
	for _, optionIndex := range optionIndexes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO poll_vote (poll_uid, memo_id, voter_id, option_index) VALUES ($1, $2, $3, $4)`, uid, memoID, voterID, optionIndex); err != nil {
			return errors.Wrap(err, "failed to insert poll vote")
		}
	}
	if err := tx.Commit(); err != nil {
		return errors.Wrap(err, "failed to commit poll votes")
	}
	return nil
}

// writeMemoDueTime records memoID's reminder due time, or removes it when dueTs
// is nil. The fired time is kept, so the reminder fires again only for a new
// due time. Memo writes pass their transaction, so the due time commits with
// the content it was parsed from.
func writeMemoDueTime(ctx context.Context, executor memoUpdateExecer, memoID int32, dueTs *int64) error {
	if dueTs == nil {
		if _, err := executor.ExecContext(ctx, `DELETE FROM memo_reminder WHERE memo_id = $1`, memoID); err != nil {
			return errors.Wrap(err, "failed to clear memo due time")
		}
		return nil
	}
	if _, err := executor.ExecContext(ctx, `INSERT INTO memo_reminder (memo_id, due_ts) VALUES ($1, $2) ON CONFLICT (memo_id) DO UPDATE SET due_ts = EXCLUDED.due_ts`, memoID, *dueTs); err != nil {
		return errors.Wrap(err, "failed to set memo due time")
	}
	return nil
}

// SetMemoDueTime records or removes a memo's due time while its content still
// equals content. It locks the memo row first, as memo writes do, so an edit
// in flight finishes before the check and its due time is not overwritten.
func (d *DB) SetMemoDueTime(ctx context.Context, memoID int32, content string, dueTs *int64) error {
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return errors.Wrap(err, "failed to start memo due time transaction")
	}
	defer func() { _ = tx.Rollback() }()
	var current string
	if err := tx.QueryRowContext(ctx, `SELECT content FROM memo WHERE id = $1 FOR UPDATE`, memoID).Scan(&current); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return errors.Wrap(err, "failed to lock memo")
	}
	if current != content {
		return nil
	}
	if err := writeMemoDueTime(ctx, tx, memoID, dueTs); err != nil {
		return err
	}
	return errors.Wrap(tx.Commit(), "failed to commit memo due time")
}

// ListDueMemoReminders lists due reminders of NORMAL memos that have not fired
// for their current due time.
func (d *DB) ListDueMemoReminders(ctx context.Context, now int64, limit int) ([]*store.MemoReminder, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT r.memo_id, m.creator_id, r.due_ts
		FROM memo_reminder r JOIN memo m ON m.id = r.memo_id
		WHERE r.due_ts <= $1 AND (r.fired_ts IS NULL OR r.fired_ts <> r.due_ts) AND m.row_status = 'NORMAL'
		ORDER BY r.due_ts ASC, r.memo_id ASC LIMIT $2`, now, limit)
	if err != nil {
		return nil, errors.Wrap(err, "failed to list due memo reminders")
	}
	defer rows.Close()
	reminders := []*store.MemoReminder{}
	for rows.Next() {
		reminder := &store.MemoReminder{}
		if err := rows.Scan(&reminder.MemoID, &reminder.CreatorID, &reminder.DueTs); err != nil {
			return nil, errors.Wrap(err, "failed to scan memo reminder")
		}
		reminders = append(reminders, reminder)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, "failed to iterate memo reminders")
	}
	return reminders, nil
}

// MarkMemoReminderFired records the due time a reminder fired for, unless the
// due time changed meanwhile.
func (d *DB) MarkMemoReminderFired(ctx context.Context, memoID int32, dueTs int64) error {
	if _, err := d.db.ExecContext(ctx, `UPDATE memo_reminder SET fired_ts = $1 WHERE memo_id = $2 AND due_ts = $3`, dueTs, memoID, dueTs); err != nil {
		return errors.Wrap(err, "failed to mark memo reminder fired")
	}
	return nil
}

// deleteAddonDataByMemoIDsTx deletes the poll votes, poll bindings and
// reminders of deleted memos.
func deleteAddonDataByMemoIDsTx(ctx context.Context, tx *sql.Tx, memoIDs []int32) error {
	for _, table := range []string{"poll_vote", "poll", "memo_reminder"} {
		for _, batch := range deleteUserBatches(memoIDs, deleteUserBatchSize) {
			clause, args := deleteUserInClause(1, batch)
			if _, err := tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE memo_id IN `+clause, args...); err != nil {
				return errors.Wrapf(err, "failed to delete %s rows of deleted memos", table)
			}
		}
	}
	return nil
}

// deletePollVotesByVoterTx deletes a deleted user's votes on other users' polls.
func deletePollVotesByVoterTx(ctx context.Context, tx *sql.Tx, userID int32) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM poll_vote WHERE voter_id = `+deleteUserPlaceholder(1), userID)
	return err
}
