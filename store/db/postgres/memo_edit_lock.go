package postgres

import (
	"context"
	"database/sql"

	"github.com/usememos/memos/store"
)

const memoEditLockColumns = "edit_session_hash, edit_session_expires_ts, FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::bigint"

// AcquireMemoEditLock reserves the memo if the caller still has edit authority and the slot is available.
func (d *DB) AcquireMemoEditLock(ctx context.Context, lock *store.MemoEditLock) error {
	result, err := d.db.ExecContext(ctx, `UPDATE memo SET edit_session_hash = $1, edit_session_expires_ts = FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::bigint + $2
WHERE id = $3 AND (
  (edit_session_hash = $1 AND edit_session_expires_ts > FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::bigint) OR
  (NOT $4 AND edit_session_expires_ts <= FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::bigint)
) AND EXISTS (
    SELECT 1 FROM "user" u WHERE u.id = $5 AND u.row_status = 'NORMAL' AND (
      u.role = 'ADMIN' OR u.id = memo.creator_id OR (
        memo.row_status = 'NORMAL' AND memo.visibility IN ('PUBLIC', 'PROTECTED', 'SPACE') AND EXISTS (
          SELECT 1 FROM space_member sm JOIN space s ON s.id = sm.space_id
          WHERE sm.space_id = memo.space_id AND sm.user_id = u.id AND sm.status = 'ACTIVE' AND sm.role = 'ADMIN'
        )
      )
    )
  )`,
		lock.SessionHash, store.MemoEditLockSeconds, lock.MemoID, lock.Renew, lock.ActorUserID,
	)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return lock.Unavailable()
	}
	return nil
}

// ReleaseMemoEditLock only clears a lock matching this editing session.
func (d *DB) ReleaseMemoEditLock(ctx context.Context, memoID int32, sessionHash string) error {
	_, err := d.db.ExecContext(ctx,
		"UPDATE memo SET edit_session_hash = '', edit_session_expires_ts = 0 WHERE id = $1 AND edit_session_hash = $2",
		memoID, sessionHash,
	)
	return err
}

func checkMemoEditLock(ctx context.Context, tx *sql.Tx, memoID int32, sessionHash string) error {
	var lock store.MemoEditLockState
	err := tx.QueryRowContext(ctx, "SELECT "+memoEditLockColumns+" FROM memo WHERE id = $1 FOR UPDATE", memoID).
		Scan(&lock.SessionHash, &lock.ExpiresTs, &lock.NowTs)
	if err != nil {
		return err
	}
	return lock.Validate(sessionHash)
}
