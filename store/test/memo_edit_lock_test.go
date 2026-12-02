package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/store"
)

func TestMemoEditLockMigrationAndExclusiveAcquisition(t *testing.T) {
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()

	owner, err := ts.CreateUser(ctx, &store.User{Username: "lock-owner", Role: store.RoleUser})
	require.NoError(t, err)
	admin, err := ts.CreateUser(ctx, &store.User{Username: "lock-editor", Role: store.RoleUser})
	require.NoError(t, err)
	space, err := ts.CreateSpace(ctx, &store.Space{UID: "lock-space", Title: "Lock Space"}, owner.ID)
	require.NoError(t, err)
	_, err = createSpaceMemberForTest(ctx, ts, &store.SpaceMember{SpaceID: space.ID, UserID: admin.ID, Role: store.SpaceMemberRoleAdmin}, owner.ID)
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{
		UID: "lock-target", CreatorID: owner.ID, Content: "preserved", Visibility: store.SpaceAudience, SpaceID: &space.ID,
	})
	require.NoError(t, err)
	dropMemoEditLockColumns(ctx, t, ts)
	setSchemaVersion(ctx, t, ts, "26.12.1")
	require.NoError(t, ts.Migrate(ctx))
	stored, err := ts.GetMemo(ctx, &store.FindMemo{ID: &memo.ID})
	require.NoError(t, err)
	require.Equal(t, memo.Content, stored.Content)

	editors := []store.MemoEditLock{
		{MemoID: memo.ID, ActorUserID: owner.ID, SessionHash: "owner-session"},
		{MemoID: memo.ID, ActorUserID: admin.ID, SessionHash: "admin-session"},
	}
	start := make(chan struct{})
	type result struct {
		lock store.MemoEditLock
		err  error
	}
	results := make(chan result, len(editors))
	for _, lock := range editors {
		go func() {
			<-start
			results <- result{lock: lock, err: ts.AcquireMemoEditLock(ctx, &lock)}
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first.err != nil {
		first, second = second, first
	}
	require.NoError(t, first.err)
	require.ErrorIs(t, second.err, store.ErrMemoEditLocked)
	// Acquire can be retried if the original response was lost.
	require.NoError(t, ts.AcquireMemoEditLock(ctx, &first.lock))
	first.lock.Renew = true
	require.NoError(t, ts.AcquireMemoEditLock(ctx, &first.lock))
	require.NoError(t, ts.ReleaseMemoEditLock(ctx, memo.ID, second.lock.SessionHash))
	require.ErrorIs(t, ts.AcquireMemoEditLock(ctx, &second.lock), store.ErrMemoEditLocked)
	require.NoError(t, ts.ReleaseMemoEditLock(ctx, memo.ID, first.lock.SessionHash))
	require.NoError(t, ts.AcquireMemoEditLock(ctx, &second.lock))
}

func TestMemoEditLockMigrationFromPreviewSchema(t *testing.T) {
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()

	owner, err := ts.CreateUser(ctx, &store.User{Username: "preview-lock-owner", Role: store.RoleUser})
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{UID: "preview-lock-memo", CreatorID: owner.ID, Content: "A draft", Visibility: store.Private})
	require.NoError(t, err)
	lock := &store.MemoEditLock{MemoID: memo.ID, ActorUserID: owner.ID, SessionHash: "preview-session"}
	require.NoError(t, ts.AcquireMemoEditLock(ctx, lock))

	_, err = ts.GetDriver().GetDB().ExecContext(ctx, "DROP TABLE memo_embedding")
	require.NoError(t, err)
	setSchemaVersion(ctx, t, ts, "26.11.2")
	require.NoError(t, ts.Migrate(ctx))
	setting, err := ts.GetInstanceBasicSetting(ctx)
	require.NoError(t, err)
	require.Equal(t, "26.12.2", setting.SchemaVersion)
	lock.Renew = true
	require.NoError(t, ts.AcquireMemoEditLock(ctx, lock))
}

func TestAttachmentContentReplacementChecksMemoEditLock(t *testing.T) {
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()

	owner, err := ts.CreateUser(ctx, &store.User{Username: "drawing-owner", Role: store.RoleUser})
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{
		UID: "drawing-memo", CreatorID: owner.ID, Content: "A drawing", Visibility: store.Private,
	})
	require.NoError(t, err)
	attachment, err := ts.CreateAttachment(ctx, &store.Attachment{
		UID: "memo-drawing", CreatorID: owner.ID, MemoID: &memo.ID, Filename: "drawing.txt",
		Type: "text/plain", Blob: []byte("original"), Size: 8,
	})
	require.NoError(t, err)
	replace := func(session, text string) error {
		return ts.UpdateAttachment(ctx, &store.UpdateAttachment{
			ID: attachment.ID,
			Content: &store.AttachmentContent{
				Type: "text/plain", Size: int64(len(text)), Blob: []byte(text),
			},
			Policy: &store.MemoWritePolicy{ActorUserID: owner.ID, EditSessionHash: session},
		})
	}

	lock := &store.MemoEditLock{MemoID: memo.ID, ActorUserID: owner.ID, SessionHash: "current-session"}
	require.NoError(t, ts.AcquireMemoEditLock(ctx, lock))
	require.ErrorIs(t, replace("", "missing session"), store.ErrMemoEditLocked)
	require.ErrorIs(t, replace("older-session", "older content"), store.ErrMemoEditLocked)
	require.NoError(t, replace(lock.SessionHash, "current content"))
	stored, err := ts.GetAttachment(ctx, &store.FindAttachment{ID: &attachment.ID, GetBlob: true})
	require.NoError(t, err)
	require.Equal(t, "current content", string(stored.Blob))

	require.NoError(t, ts.ReleaseMemoEditLock(ctx, memo.ID, lock.SessionHash))
	require.ErrorIs(t, replace(lock.SessionHash, "late session"), store.ErrMemoEditLockLost)
	require.NoError(t, replace("", "one-shot content"))
}

func dropMemoEditLockColumns(ctx context.Context, t *testing.T, ts *store.Store) {
	t.Helper()
	db := ts.GetDriver().GetDB()
	_, err := db.ExecContext(ctx, "ALTER TABLE memo DROP COLUMN edit_session_hash")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "ALTER TABLE memo DROP COLUMN edit_session_expires_ts")
	require.NoError(t, err)
}
