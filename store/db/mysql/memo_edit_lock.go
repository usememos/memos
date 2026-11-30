package mysql

import (
	"context"
	"database/sql"

	"github.com/usememos/memos/store"
)

const memoEditLockColumns = "edit_session_hash, edit_session_expires_ts, UNIX_TIMESTAMP()"

const memoEditLockActorPredicate = `EXISTS (
  SELECT 1 FROM ` + "`user`" + ` u WHERE u.id = ? AND u.row_status = 'NORMAL' AND (
    u.role = 'ADMIN' OR u.id = memo.creator_id OR (
      memo.row_status = 'NORMAL' AND memo.visibility IN ('PUBLIC', 'PROTECTED', 'SPACE') AND EXISTS (
        SELECT 1 FROM space_member sm JOIN space s ON s.id = sm.space_id
        WHERE sm.space_id = memo.space_id AND sm.user_id = u.id AND sm.status = 'ACTIVE' AND sm.role = 'ADMIN'
      )
    )
  )
)`

// AcquireMemoEditLock reserves the memo if the caller still has edit authority and the slot is available.
func (d *DB) AcquireMemoEditLock(ctx context.Context, lock *store.MemoEditLock) error {
	result, err := d.db.ExecContext(ctx, `UPDATE memo SET edit_session_hash = ?, edit_session_expires_ts = UNIX_TIMESTAMP() + ?
WHERE id = ? AND (
  (edit_session_hash = ? AND edit_session_expires_ts > UNIX_TIMESTAMP()) OR
  (NOT ? AND edit_session_expires_ts <= UNIX_TIMESTAMP())
) AND `+memoEditLockActorPredicate,
		lock.SessionHash, store.MemoEditLockSeconds, lock.MemoID, lock.SessionHash, lock.Renew, lock.ActorUserID,
	)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		// MySQL counts changed rows. A retry in the same second can match
		// the live session without changing either column.
		var held bool
		if err := d.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM memo
WHERE id = ? AND edit_session_hash = ? AND edit_session_expires_ts > UNIX_TIMESTAMP() AND `+memoEditLockActorPredicate+`)`,
			lock.MemoID, lock.SessionHash, lock.ActorUserID,
		).Scan(&held); err != nil {
			return err
		}
		if !held {
			return lock.Unavailable()
		}
	}
	return nil
}

// ReleaseMemoEditLock only clears a lock matching this editing session.
func (d *DB) ReleaseMemoEditLock(ctx context.Context, memoID int32, sessionHash string) error {
	_, err := d.db.ExecContext(ctx,
		"UPDATE `memo` SET edit_session_hash = '', edit_session_expires_ts = 0 WHERE id = ? AND edit_session_hash = ?",
		memoID, sessionHash,
	)
	return err
}

func checkMemoEditLock(ctx context.Context, tx *sql.Tx, memoID int32, sessionHash string) error {
	var lock store.MemoEditLockState
	err := tx.QueryRowContext(ctx, "SELECT "+memoEditLockColumns+" FROM `memo` WHERE id = ? FOR UPDATE", memoID).
		Scan(&lock.SessionHash, &lock.ExpiresTs, &lock.NowTs)
	if err != nil {
		return err
	}
	return lock.Validate(sessionHash)
}
