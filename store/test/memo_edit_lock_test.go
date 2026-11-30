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
	setSchemaVersion(ctx, t, ts, "26.11.1")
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

func dropMemoEditLockColumns(ctx context.Context, t *testing.T, ts *store.Store) {
	t.Helper()
	db := ts.GetDriver().GetDB()
	_, err := db.ExecContext(ctx, "ALTER TABLE memo DROP COLUMN edit_session_hash")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "ALTER TABLE memo DROP COLUMN edit_session_expires_ts")
	require.NoError(t, err)
}
