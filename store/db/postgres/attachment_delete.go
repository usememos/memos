package postgres

import (
	"context"
	"database/sql"

	"github.com/pkg/errors"

	"github.com/usememos/memos/store"
)

func (d *DB) DeleteAttachmentsWithPolicy(ctx context.Context, policy *store.AttachmentDeletionPolicy, attachmentIDs []int32) error {
	if policy == nil || policy.ActorUserID <= 0 {
		return store.ErrMemoPermissionDenied
	}
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return errors.Wrap(err, "failed to begin attachment delete transaction")
	}
	defer func() { _ = tx.Rollback() }()

	actor, err := requirePostgresActiveMemoActor(ctx, tx, policy.ActorUserID)
	if err != nil {
		return err
	}
	attachments, err := listPostgresAttachmentSnapshots(ctx, tx, attachmentIDs)
	if err != nil {
		return errors.Wrap(err, "failed to read attachment delete targets")
	}
	memoIDs, err := store.ValidateAttachmentMutationTargets(policy.ActorUserID, actor.Admin, attachmentIDs, attachments)
	if err != nil {
		return err
	}
	if err := store.ValidateAttachmentDeletionMemoSnapshots(memoIDs, policy.ExpectedMemoContents); err != nil {
		return err
	}
	if err := authorizePostgresAttachmentMutation(ctx, tx, policy.ActorUserID, actor.Admin, memoIDs, policy.ExpectedMemoContents); err != nil {
		return err
	}

	for _, batch := range deleteUserBatches(attachmentIDs, deleteUserBatchSize) {
		clause, args := deleteUserInClause(1, batch)
		result, err := tx.ExecContext(ctx, "DELETE FROM attachment WHERE id IN "+clause, args...)
		if err != nil {
			return errors.Wrap(err, "failed to delete attachments")
		}
		if rows, err := result.RowsAffected(); err != nil {
			return errors.Wrap(err, "failed to count deleted attachments")
		} else if rows != int64(len(batch)) {
			return store.ErrMemoMutationConflict
		}
	}
	if err := tx.Commit(); err != nil {
		return errors.Wrap(err, "failed to commit attachment deletion")
	}
	return nil
}

func listPostgresAttachmentSnapshots(ctx context.Context, tx *sql.Tx, attachmentIDs []int32) ([]*store.Attachment, error) {
	attachments := make([]*store.Attachment, 0, len(attachmentIDs))
	seen := make(map[int32]struct{}, len(attachmentIDs))
	for _, batch := range deleteUserBatches(attachmentIDs, deleteUserBatchSize) {
		clause, args := deleteUserInClause(1, batch)
		if err := appendDeleteUserAttachments(ctx, tx, `SELECT id, uid, creator_id, memo_id, storage_type, reference, payload
			FROM attachment WHERE id IN `+clause+` ORDER BY id`, args, seen, &attachments); err != nil {
			return nil, err
		}
	}
	return attachments, nil
}

type attachmentMemo struct {
	snapshot *store.MemoWriteSnapshot
	content  string
}

func authorizePostgresAttachmentMutation(
	ctx context.Context,
	tx *sql.Tx,
	actorUserID int32,
	actorIsAdmin bool,
	memoIDs []int32,
	expectedMemoContents map[int32]string,
) error {
	memos := make(map[int32]*attachmentMemo, len(memoIDs))
	for _, batch := range deleteUserBatches(memoIDs, deleteUserBatchSize) {
		if err := readPostgresAttachmentMemos(ctx, tx, actorUserID, actorIsAdmin, batch, memos); err != nil {
			return errors.Wrap(err, "failed to read attachment memos")
		}
	}

	policy := &store.MemoWritePolicy{ActorUserID: actorUserID}
	for _, memoID := range memoIDs {
		memo, ok := memos[memoID]
		if !ok {
			return store.ErrMemoMutationConflict
		}
		if err := store.ValidateMemoWriteSnapshot(policy, nil, memo.snapshot); err != nil {
			return err
		}
		if expectedMemoContents != nil {
			expectedContent, ok := expectedMemoContents[memoID]
			if !ok || memo.content != expectedContent {
				return store.ErrMemoMutationConflict
			}
		}
	}
	return nil
}

// readPostgresAttachmentMemos adds the memos in memoIDs to memos, with whether each
// memo's Space exists and whether the actor is an active member of it.
func readPostgresAttachmentMemos(
	ctx context.Context,
	tx *sql.Tx,
	actorUserID int32,
	actorIsAdmin bool,
	memoIDs []int32,
	memos map[int32]*attachmentMemo,
) error {
	clause, args := deleteUserInClause(2, memoIDs)
	rows, err := tx.QueryContext(ctx, `SELECT memo.id, memo.creator_id, memo.row_status, memo.space_id, memo.visibility, memo.content,
		EXISTS(SELECT 1 FROM space WHERE space.id = memo.space_id),
		EXISTS(SELECT 1 FROM space_member WHERE space_member.space_id = memo.space_id AND space_member.user_id = $1
			AND space_member.status = 'ACTIVE' AND space_member.role IN ('ADMIN', 'USER'))
		FROM memo WHERE memo.id IN `+clause, append([]any{actorUserID}, args...)...)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		var memoID int32
		var spaceID sql.NullInt64
		memo := &attachmentMemo{snapshot: &store.MemoWriteSnapshot{ActorIsAdmin: actorIsAdmin}}
		if err := rows.Scan(
			&memoID, &memo.snapshot.CreatorID, &memo.snapshot.RowStatus, &spaceID, &memo.snapshot.Visibility, &memo.content,
			&memo.snapshot.SourceSpaceExists, &memo.snapshot.SourceMemberActive,
		); err != nil {
			return err
		}
		memo.snapshot.SpaceID = store.NullInt32Pointer(spaceID)
		memos[memoID] = memo
	}
	return rows.Err()
}
