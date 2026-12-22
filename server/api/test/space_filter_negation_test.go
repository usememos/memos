package test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func TestSpaceFilterNegation(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "negation-owner")
	require.NoError(t, err)
	member, err := ts.CreateRegularUser(ctx, "negation-member")
	require.NoError(t, err)
	outsider, err := ts.CreateRegularUser(ctx, "negation-outsider")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memberCtx := ts.CreateUserContext(ctx, member.ID)
	outsiderCtx := ts.CreateUserContext(ctx, outsider.ID)

	targetSpace, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "negation-target", Title: "Target"}, owner.ID)
	require.NoError(t, err)
	otherSpace, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "negation-other", Title: "Other"}, owner.ID)
	require.NoError(t, err)
	for _, space := range []*store.Space{targetSpace, otherSpace} {
		_, err := ts.InviteAndAcceptSpaceMember(ctx, &store.SpaceMember{
			SpaceID: space.ID,
			UserID:  member.ID,
			Role:    store.SpaceMemberRoleUser,
		}, owner.ID)
		require.NoError(t, err)
	}

	targetName := "spaces/" + targetSpace.UID
	otherName := "spaces/" + otherSpace.UID
	filter := fmt.Sprintf(`!(space == %q)`, targetName)

	createMemo := func(content string, visibility apipb.Visibility, space, parent *string) *apipb.Memo {
		t.Helper()
		memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
			Content:    content,
			Visibility: visibility,
			Space:      space,
			Parent:     parent,
		}})
		require.NoError(t, err)
		return memo
	}
	targetMemo := createMemo("target #target", apipb.Visibility_SPACE, &targetName, nil)
	otherMemo := createMemo("other #other", apipb.Visibility_SPACE, &otherName, nil)
	unassignedMemo := createMemo("unassigned #unassigned", apipb.Visibility_PROTECTED, nil, nil)
	createMemo("comment #comment", apipb.Visibility_PROTECTED, nil, &otherMemo.Name)

	t.Run("ListMemos/member_excludes_target_and_keeps_other_and_unassigned", func(t *testing.T) {
		response, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{Filter: filter, PageSize: 50})
		require.NoError(t, err)
		require.ElementsMatch(t, []string{"other #other", "unassigned #unassigned", "comment #comment"}, memoContents(response.Memos))
	})

	t.Run("ListMemos/composes_with_parent_null", func(t *testing.T) {
		response, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{
			Filter:   "parent == null && " + filter,
			PageSize: 50,
		})
		require.NoError(t, err)
		require.ElementsMatch(t, []string{"other #other", "unassigned #unassigned"}, memoContents(response.Memos))
	})

	t.Run("MemoView/create_then_use_same_filter", func(t *testing.T) {
		view, err := ts.Service.CreateMemoView(memberCtx, &apipb.CreateMemoViewRequest{
			Parent: "users/" + member.Username,
			MemoView: &apipb.MemoView{
				Title:  "Not Target",
				Filter: filter,
			},
		})
		require.NoError(t, err)
		require.Equal(t, filter, view.Filter)

		response, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{Filter: view.Filter, PageSize: 50})
		require.NoError(t, err)
		require.ElementsMatch(t, []string{"other #other", "unassigned #unassigned", "comment #comment"}, memoContents(response.Memos))
	})

	t.Run("ListMemos/outsider_and_missing_space_return_not_found", func(t *testing.T) {
		_, err := ts.Service.ListMemos(outsiderCtx, &apipb.ListMemosRequest{Filter: filter})
		require.Equal(t, codes.NotFound, status.Code(err))

		_, err = ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{
			Filter: fmt.Sprintf(`!(space == %q)`, "spaces/does-not-exist"),
		})
		require.Equal(t, codes.NotFound, status.Code(err))
	})

	t.Run("ListMemos/anonymous_returns_unauthenticated", func(t *testing.T) {
		_, err := ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{Filter: filter})
		require.Equal(t, codes.Unauthenticated, status.Code(err))
	})

	t.Run("ListMemos/other_operators", func(t *testing.T) {
		for _, tt := range []struct {
			filter   string
			expected []string
		}{
			{fmt.Sprintf(`space != %q`, targetName), []string{"other #other", "unassigned #unassigned", "comment #comment"}},
			{fmt.Sprintf(`space in [%q, %q]`, targetName, otherName), []string{"target #target", "other #other"}},
			{fmt.Sprintf(`!(space in [%q, %q])`, targetName, otherName), []string{"unassigned #unassigned", "comment #comment"}},
			{`space != null`, []string{"target #target", "other #other"}},
			{`!(space == null)`, []string{"target #target", "other #other"}},
		} {
			response, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{Filter: tt.filter, PageSize: 50})
			require.NoError(t, err, tt.filter)
			require.ElementsMatch(t, tt.expected, memoContents(response.Memos), tt.filter)
		}
	})

	t.Run("ListMemos/every_named_space_requires_membership", func(t *testing.T) {
		for _, filter := range []string{
			fmt.Sprintf(`space != %q`, targetName),
			fmt.Sprintf(`space in [%q]`, targetName),
			fmt.Sprintf(`!(space in [%q])`, targetName),
		} {
			_, err := ts.Service.ListMemos(outsiderCtx, &apipb.ListMemosRequest{Filter: filter})
			require.Equal(t, codes.NotFound, status.Code(err), filter)
			_, err = ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{Filter: filter})
			require.Equal(t, codes.Unauthenticated, status.Code(err), filter)
		}
		_, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{
			Filter: fmt.Sprintf(`space in [%q, "spaces/does-not-exist"]`, targetName),
		})
		require.Equal(t, codes.NotFound, status.Code(err))

		// A null comparison names no Space, and the read policy still hides the
		// Space memos an outsider cannot read.
		response, err := ts.Service.ListMemos(outsiderCtx, &apipb.ListMemosRequest{Filter: `space != null`, PageSize: 50})
		require.NoError(t, err)
		require.Empty(t, response.Memos)
	})

	createAttachment := func(uid string, creatorID int32, memo *apipb.Memo) {
		t.Helper()
		var memoID *int32
		if memo != nil {
			uid := memo.Name[len("memos/"):]
			storedMemo, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
			require.NoError(t, err)
			require.NotNil(t, storedMemo)
			memoID = &storedMemo.ID
		}
		_, err := ts.Store.CreateAttachment(ctx, &store.Attachment{
			UID:       uid,
			CreatorID: creatorID,
			Filename:  uid + ".txt",
			Type:      "text/plain",
			MemoID:    memoID,
		})
		require.NoError(t, err)
	}
	createAttachment("negation-target-file", owner.ID, targetMemo)
	createAttachment("negation-other-file", owner.ID, otherMemo)
	createAttachment("negation-unassigned-file", owner.ID, unassignedMemo)
	createAttachment("negation-unlinked-file", member.ID, nil)

	attachmentFilenames := func(response *apipb.ListAttachmentsResponse) []string {
		t.Helper()
		filenames := make([]string, 0, len(response.Attachments))
		for _, attachment := range response.Attachments {
			filenames = append(filenames, attachment.Filename)
		}
		return filenames
	}

	t.Run("ListAttachments/member_excludes_target_and_keeps_other_unassigned_and_unlinked", func(t *testing.T) {
		response, err := ts.Service.ListAttachments(memberCtx, &apipb.ListAttachmentsRequest{Filter: filter, PageSize: 100})
		require.NoError(t, err)
		require.ElementsMatch(t, []string{
			"negation-other-file.txt",
			"negation-unassigned-file.txt",
			"negation-unlinked-file.txt",
		}, attachmentFilenames(response))

		_, err = ts.Service.ListAttachments(outsiderCtx, &apipb.ListAttachmentsRequest{Filter: filter, PageSize: 100})
		require.Equal(t, codes.NotFound, status.Code(err))
		_, err = ts.Service.ListAttachments(memberCtx, &apipb.ListAttachmentsRequest{
			Filter: fmt.Sprintf(`!(space == %q)`, "spaces/does-not-exist"),
		})
		require.Equal(t, codes.NotFound, status.Code(err))
	})

	t.Run("UserStats/exclusion_matches_memo_counts_and_tags", func(t *testing.T) {
		stats, err := ts.Service.GetUserStats(ownerCtx, &apipb.GetUserStatsRequest{
			Name:   "users/" + owner.Username,
			Filter: filter,
		})
		require.NoError(t, err)
		require.Equal(t, int32(3), stats.TotalMemoCount)
		require.Equal(t, int32(1), stats.TagCounts["other"])
		require.Equal(t, int32(1), stats.TagCounts["unassigned"])
		require.Equal(t, int32(1), stats.TagCounts["comment"])
		require.NotContains(t, stats.TagCounts, "target")

		listed, err := ts.Service.ListUserStats(memberCtx, &apipb.ListUserStatsRequest{
			Parent: "users/-",
			Filter: filter,
		})
		require.NoError(t, err)
		require.Len(t, listed.UserStats, 1)
		require.Equal(t, int32(3), listed.UserStats[0].TotalMemoCount)
		require.Equal(t, int32(1), listed.UserStats[0].TagCounts["other"])
		require.Equal(t, int32(1), listed.UserStats[0].TagCounts["unassigned"])
		require.Equal(t, int32(1), listed.UserStats[0].TagCounts["comment"])
		require.NotContains(t, listed.UserStats[0].TagCounts, "target")
	})
}
