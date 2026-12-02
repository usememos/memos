package test

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func TestMemoEditLockProtectsUpdatesAndRecoversAfterExpiration(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	author, err := ts.CreateRegularUser(ctx, "memo-lock-author")
	require.NoError(t, err)
	editor, err := ts.CreateRegularUser(ctx, "memo-lock-editor")
	require.NoError(t, err)
	reader, err := ts.CreateRegularUser(ctx, "memo-lock-reader")
	require.NoError(t, err)
	authorCtx := ts.CreateUserContext(ctx, author.ID)
	editorCtx := ts.CreateUserContext(ctx, editor.ID)
	readerCtx := ts.CreateUserContext(ctx, reader.ID)

	space, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "memo-lock-space", Title: "Edit lock"}, author.ID)
	require.NoError(t, err)
	for _, member := range []store.SpaceMember{
		{SpaceID: space.ID, UserID: editor.ID, Role: store.SpaceMemberRoleAdmin},
		{SpaceID: space.ID, UserID: reader.ID, Role: store.SpaceMemberRoleUser},
	} {
		_, err := ts.InviteAndAcceptSpaceMember(ctx, &member, author.ID)
		require.NoError(t, err)
	}

	memo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "original", Visibility: apipb.Visibility_SPACE, Space: new("spaces/" + space.UID),
	}})
	require.NoError(t, err)
	acquire := func(ctx context.Context, sessionID string, renew bool) error {
		_, err := ts.Service.AcquireMemoEditLock(ctx, &apipb.AcquireMemoEditLockRequest{Name: memo.Name, SessionId: sessionID, Renew: renew})
		return err
	}
	save := func(ctx context.Context, sessionID, content string) (*apipb.Memo, error) {
		return ts.Service.UpdateMemo(ctx, &apipb.UpdateMemoRequest{
			Memo:          &apipb.Memo{Name: memo.Name, Content: content},
			UpdateMask:    &fieldmaskpb.FieldMask{Paths: []string{"content", "update_time"}},
			EditSessionId: sessionID,
		})
	}
	require.Equal(t, codes.Unauthenticated, status.Code(acquire(ctx, "guest-session", false)))
	require.Equal(t, codes.PermissionDenied, status.Code(acquire(readerCtx, "reader-session", false)))
	require.NoError(t, acquire(editorCtx, "first-session", false))
	require.NoError(t, acquire(editorCtx, "first-session", true))
	require.Equal(t, codes.Aborted, status.Code(acquire(authorCtx, "author-session", false)))
	require.Equal(t, codes.Aborted, status.Code(acquire(editorCtx, "second-tab", false)))
	_, err = save(authorCtx, "", "another user's save")
	require.Equal(t, codes.Aborted, status.Code(err))
	_, err = save(authorCtx, "first-session", "same ID from a different user")
	require.Equal(t, codes.Aborted, status.Code(err))
	_, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Pinned: true},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"pinned"}},
	})
	require.Equal(t, codes.Aborted, status.Code(err))
	_, err = ts.Service.ReleaseMemoEditLock(authorCtx, &apipb.ReleaseMemoEditLockRequest{Name: memo.Name, SessionId: "first-session"})
	require.NoError(t, err)
	require.Equal(t, codes.Aborted, status.Code(acquire(authorCtx, "author-session", false)))

	saved, err := save(editorCtx, "first-session", "edited by the holder")
	require.NoError(t, err)
	require.Equal(t, "edited by the holder", saved.Content)
	require.False(t, saved.Pinned)
	_, err = ts.Store.GetDriver().GetDB().ExecContext(ctx, "UPDATE memo SET edit_session_expires_ts = 0 WHERE uid = ?", strings.TrimPrefix(memo.Name, "memos/"))
	require.NoError(t, err)
	require.Equal(t, codes.Aborted, status.Code(acquire(editorCtx, "first-session", true)))
	_, err = save(editorCtx, "first-session", "expired save")
	require.Equal(t, codes.Aborted, status.Code(err))

	require.NoError(t, acquire(authorCtx, "author-session", false))
	_, err = ts.Service.ReleaseMemoEditLock(editorCtx, &apipb.ReleaseMemoEditLockRequest{Name: memo.Name, SessionId: "first-session"})
	require.NoError(t, err)
	require.NoError(t, acquire(authorCtx, "author-session", true))
	_, err = ts.Service.ReleaseMemoEditLock(authorCtx, &apipb.ReleaseMemoEditLockRequest{Name: memo.Name, SessionId: "author-session"})
	require.NoError(t, err)
	saved, err = save(authorCtx, "", "a one-shot update after release")
	require.NoError(t, err)
	require.Equal(t, "a one-shot update after release", saved.Content)
}
