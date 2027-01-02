package test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func TestAnonymousMemoAccessFollowsInstanceAccessSetting(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "access-mode-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "public memo",
		Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)

	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
	_, err = ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{})
	require.NoError(t, err)

	require.NoError(t, ts.SetInstanceAccessMode(ctx, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PRIVATE))
	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: memo.Name})
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	_, err = ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{})
	require.Equal(t, codes.Unauthenticated, status.Code(err))

	_, err = ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)

	require.NoError(t, ts.SetInstanceAccessMode(ctx, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC))
	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
}

func TestInstanceAdminIsSuperuserForNamedMemoOperations(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "superuser-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	admin, err := ts.CreateHostUser(ctx, "superuser-admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	other, err := ts.CreateRegularUser(ctx, "superuser-other")
	require.NoError(t, err)
	otherCtx := ts.CreateUserContext(ctx, other.ID)

	space, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "superuser-space", Title: "Superuser"}, owner.ID)
	require.NoError(t, err)
	private, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "private memo",
		Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	spaceMemo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "members only",
		Visibility: apipb.Visibility_SPACE,
		Space:      new("spaces/" + space.UID),
	}})
	require.NoError(t, err)

	// Point reads bypass audience and membership for the administrator only.
	_, err = ts.Service.GetMemo(otherCtx, &apipb.GetMemoRequest{Name: private.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	got, err := ts.Service.GetMemo(adminCtx, &apipb.GetMemoRequest{Name: private.Name})
	require.NoError(t, err)
	require.Equal(t, "private memo", got.Content)
	got, err = ts.Service.GetMemo(adminCtx, &apipb.GetMemoRequest{Name: spaceMemo.Name})
	require.NoError(t, err, "a SPACE memo is readable by name without membership")
	require.Equal(t, "spaces/"+space.UID, got.GetSpace())

	// Collections keep the audience predicate.
	feed, err := ts.Service.ListMemos(adminCtx, &apipb.ListMemosRequest{PageSize: 50})
	require.NoError(t, err)
	for _, candidate := range feed.Memos {
		require.NotEqual(t, private.Name, candidate.Name, "another user's PRIVATE memo must not surface in the administrator's feed")
		require.NotEqual(t, spaceMemo.Name, candidate.Name, "a SPACE memo must not surface without membership")
	}
	_, err = ts.Service.ListMemos(adminCtx, &apipb.ListMemosRequest{Filter: `space == "spaces/` + space.UID + `"`})
	require.Equal(t, codes.NotFound, status.Code(err), "the Space feed stays membership-only")

	// Named mutations: content, audience, placement, comments, and deletion.
	_, err = ts.Service.UpdateMemo(otherCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: private.Name, Content: "hijacked"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	updated, err := ts.Service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: private.Name, Content: "edited by admin"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	require.Equal(t, "edited by admin", updated.Content)
	require.Equal(t, "users/"+owner.Username, updated.Creator, "authorship is unchanged")
	_, err = ts.Service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: spaceMemo.Name, Content: "edited without membership"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	_, err = ts.Service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: private.Name, Visibility: apipb.Visibility_SPACE, Space: new("spaces/" + space.UID)},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"visibility", "space"}},
	})
	require.NoError(t, err, "an administrator places memos in a Space they are not a member of")
	_, err = ts.Service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: private.Name, Space: new("spaces/does-not-exist")},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.Equal(t, codes.NotFound, status.Code(err), "structural validity still applies")
	_, err = ts.Service.CreateMemo(adminCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(spaceMemo.Name), Content: "admin comment"},
	})
	require.NoError(t, err, "participation does not require membership")

	_, err = ts.Service.DeleteMemo(otherCtx, &apipb.DeleteMemoRequest{Name: private.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	_, err = ts.Service.DeleteMemo(adminCtx, &apipb.DeleteMemoRequest{Name: private.Name})
	require.NoError(t, err)
	_, err = ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: private.Name})
	require.Equal(t, codes.NotFound, status.Code(err))

	// An archived administrator holds no privilege. Another administrator
	// must remain for the instance to allow the archive.
	_, err = ts.CreateHostUser(ctx, "superuser-admin-successor")
	require.NoError(t, err)
	archived := store.Archived
	_, err = ts.Store.UpdateUser(ctx, &store.UpdateUser{ID: admin.ID, RowStatus: &archived})
	require.NoError(t, err)
	_, err = ts.Service.GetMemo(adminCtx, &apipb.GetMemoRequest{Name: spaceMemo.Name})
	require.Error(t, err)
}

func TestMemoReadAllowsArchivedCreatorAccordingToAudience(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	creator, err := ts.CreateRegularUser(ctx, "archived-memo-creator")
	require.NoError(t, err)
	viewer, err := ts.CreateRegularUser(ctx, "archived-memo-viewer")
	require.NoError(t, err)
	creatorCtx := ts.CreateUserContext(ctx, creator.ID)
	viewerCtx := ts.CreateUserContext(ctx, viewer.ID)
	publicMemo, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "public memo by archived creator", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	protectedMemo, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "protected memo by archived creator", Visibility: apipb.Visibility_PROTECTED,
	}})
	require.NoError(t, err)
	archived := store.Archived
	_, err = ts.Store.UpdateUser(ctx, &store.UpdateUser{ID: creator.ID, RowStatus: &archived})
	require.NoError(t, err)

	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: publicMemo.Name})
	require.NoError(t, err, "creator archive must not narrow a PUBLIC memo")
	_, err = ts.Service.GetMemo(viewerCtx, &apipb.GetMemoRequest{Name: protectedMemo.Name})
	require.NoError(t, err, "creator archive must not narrow a PROTECTED memo")
}

func TestDanglingPlacementDoesNotOverrideNonSpaceAudience(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	creator, err := ts.CreateRegularUser(ctx, "dangling-placement-creator")
	require.NoError(t, err)
	creatorCtx := ts.CreateUserContext(ctx, creator.ID)
	memo, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "public memo with corrupt placement", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	memoID := parseMemoIDFromNameForTest(t, ts, memo.Name)
	_, err = ts.Store.GetDriver().GetDB().ExecContext(ctx,
		fmt.Sprintf("UPDATE memo SET space_id = 2147483000 WHERE id = %d", memoID))
	require.NoError(t, err)

	got, err := ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
	require.Nil(t, got.Space, "an invalid placement must be omitted")

	listed, err := ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{})
	require.NoError(t, err)
	require.Len(t, listed.Memos, 1)
	require.Equal(t, memo.Name, listed.Memos[0].Name)
	require.Nil(t, listed.Memos[0].Space)

	_, err = ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(memo.Name), Content: "must not participate", Visibility: apipb.Visibility_PUBLIC},
	})
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "placement-dependent participation must fail closed")
}

func TestMemoReadFailsClosedForMissingCreatorBeforePaginationAndChildren(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	creator, err := ts.CreateRegularUser(ctx, "missing-memo-creator")
	require.NoError(t, err)
	creatorCtx := ts.CreateUserContext(ctx, creator.ID)
	first, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "first valid", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	second, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "second valid", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	corrupt, err := ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "dangling creator", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	_, err = ts.Service.UpsertMemoReaction(creatorCtx, &apipb.UpsertMemoReactionRequest{
		Parent: corrupt.Name, Reaction: &apipb.Reaction{ReactionType: "eyes"},
	})
	require.NoError(t, err)
	_, err = ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(corrupt.Name), Content: "existing comment", Visibility: apipb.Visibility_PUBLIC},
	})
	require.NoError(t, err)
	corruptID := parseMemoIDFromNameForTest(t, ts, corrupt.Name)
	_, err = ts.Store.CreateAttachment(ctx, &store.Attachment{
		UID: "missing-memo-creator-attachment", CreatorID: creator.ID, Filename: "secret.txt", Type: "text/plain", MemoID: &corruptID,
	})
	require.NoError(t, err)
	_, err = ts.Store.GetDriver().GetDB().ExecContext(ctx,
		fmt.Sprintf("UPDATE memo SET creator_id = 2147483000 WHERE id = %d", corruptID))
	require.NoError(t, err)

	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: corrupt.Name})
	require.Equal(t, codes.NotFound, status.Code(err))
	_, err = ts.Service.ListMemoReactions(ctx, &apipb.ListMemoReactionsRequest{Parent: corrupt.Name})
	require.Equal(t, codes.NotFound, status.Code(err))
	_, err = ts.Service.ListMemoAttachments(ctx, &apipb.ListMemoAttachmentsRequest{Parent: corrupt.Name})
	require.Equal(t, codes.NotFound, status.Code(err))
	// A comment is a memo of its own: it is listed by its own audience, and the
	// state of the memo it comments on is not a gate.
	corruptComments, err := ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{Filter: "parent == \"" + corrupt.Name + "\""})
	require.NoError(t, err)
	require.Len(t, corruptComments.Memos, 1)
	require.Equal(t, "existing comment", corruptComments.Memos[0].Content)
	_, err = ts.Service.CreateMemo(creatorCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(corrupt.Name), Content: "must not be created", Visibility: apipb.Visibility_PUBLIC},
	})
	require.Equal(t, codes.NotFound, status.Code(err))

	listed, err := ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{PageSize: 2, Filter: "parent == null"})
	require.NoError(t, err)
	require.Len(t, listed.Memos, 2)
	require.ElementsMatch(t, []string{first.Name, second.Name}, []string{listed.Memos[0].Name, listed.Memos[1].Name},
		"a newer dangling-creator row must be filtered before the page limit")
}

func TestCreateMemoAcceptsUUID(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "test-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	const memoID = "21ec98aa-9a8f-458c-a2a3-c7dc69b6f591"
	memo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "Created with a UUID",
			Visibility: apipb.Visibility_PRIVATE,
		},
		MemoId: memoID,
	})
	require.NoError(t, err)
	require.Equal(t, "memos/"+memoID, memo.Name)
}

func TestCreateMemoKeepsPinned(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "test-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	pinned, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "Pinned from the start", Visibility: apipb.Visibility_PRIVATE, Pinned: true},
	})
	require.NoError(t, err)
	require.True(t, pinned.Pinned)
	plain, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "Not pinned", Visibility: apipb.Visibility_PRIVATE},
	})
	require.NoError(t, err)
	require.False(t, plain.Pinned)

	// The stored memo is pinned, so it leads a list ordered by pinned although it is older.
	got, err := ts.Service.GetMemo(userCtx, &apipb.GetMemoRequest{Name: pinned.Name})
	require.NoError(t, err)
	require.True(t, got.Pinned)
	list, err := ts.Service.ListMemos(userCtx, &apipb.ListMemosRequest{OrderBy: "pinned desc, create_time desc"})
	require.NoError(t, err)
	require.Len(t, list.Memos, 2)
	require.Equal(t, pinned.Name, list.Memos[0].Name)
}

func TestCreateMemoRetryAfterCommit(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	admin, err := ts.CreateHostUser(ctx, "retry-admin")
	require.NoError(t, err)
	user, err := ts.CreateRegularUser(ctx, "retry-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	file, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
		Attachment: &apipb.Attachment{Filename: "notes.txt", Type: "text/plain", Content: []byte("notes")},
	})
	require.NoError(t, err)
	request := &apipb.CreateMemoRequest{
		MemoId: "offline-retry",
		Memo: &apipb.Memo{
			Content: "original", Visibility: apipb.Visibility_PRIVATE,
			Attachments: []*apipb.Attachment{{Name: file.Name}},
		},
	}
	memo, err := ts.Service.CreateMemo(userCtx, request)
	require.NoError(t, err)
	// The first create bound the attachment. A replay still identifies the committed memo.
	_, err = ts.Service.CreateMemo(userCtx, request)
	require.Equal(t, codes.AlreadyExists, status.Code(err))
	// A different caller cannot use a refused attachment to look up this ID.
	_, err = ts.Service.CreateMemo(adminCtx, &apipb.CreateMemoRequest{
		MemoId: request.MemoId,
		Memo: &apipb.Memo{
			Content: "invalid", Visibility: apipb.Visibility_PRIVATE,
			Attachments: []*apipb.Attachment{{Name: "attachments/missing"}},
		},
	})
	require.Equal(t, codes.NotFound, status.Code(err))

	setUsageLimits(adminCtx, t, ts, &usageLimitEntry{AllUsers: true, MemoCount: new(int64(2))})
	comment := &apipb.CreateMemoRequest{
		MemoId: "last-comment",
		Memo:   &apipb.Memo{Parent: &memo.Name, Content: "last slot", Visibility: apipb.Visibility_PRIVATE},
	}
	created, err := ts.Service.CreateMemo(userCtx, comment)
	require.NoError(t, err)
	comment.Memo.Content = "edited before retry"
	_, err = ts.Service.CreateMemo(userCtx, comment)
	require.Equal(t, codes.AlreadyExists, status.Code(err))
	stored, err := ts.Service.GetMemo(userCtx, &apipb.GetMemoRequest{Name: created.Name})
	require.NoError(t, err)
	require.Equal(t, "last slot", stored.Content)
	comment.MemoId = "over-limit"
	_, err = ts.Service.CreateMemo(userCtx, comment)
	require.Equal(t, codes.ResourceExhausted, status.Code(err))
}

func TestCreateAndUpdateMemoRebuildsTagPayload(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "tag-payload-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	memo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "#book/fiction #Work #work #A\u200dB https://example.com/#hidden",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)
	require.Equal(t, []string{"book", "book/fiction", "Work", "work", "AB"}, memo.Tags)

	memo, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
		Memo: &apipb.Memo{
			Name:    memo.Name,
			Content: "#next #A\u200dB",
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	require.Equal(t, []string{"next", "AB"}, memo.Tags)

	stored, err := ts.Service.GetMemo(userCtx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
	require.Equal(t, []string{"next", "AB"}, stored.Tags)
}

func TestListMemos(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	// Create userOne
	userOne, err := ts.CreateRegularUser(ctx, "test-user-1")
	require.NoError(t, err)
	require.NotNil(t, userOne)

	// Create userOne context
	userOneCtx := ts.CreateUserContext(ctx, userOne.ID)

	// Create userTwo
	userTwo, err := ts.CreateRegularUser(ctx, "test-user-2")
	require.NoError(t, err)
	require.NotNil(t, userTwo)

	// Create userTwo context
	userTwoCtx := ts.CreateUserContext(ctx, userTwo.ID)

	// Create attachmentOne by userOne
	attachmentOne, err := ts.Service.CreateAttachment(userOneCtx, &apipb.CreateAttachmentRequest{
		Attachment: &apipb.Attachment{
			Name:     "",
			Filename: "hello.txt",
			Size:     5,
			Type:     "text/plain",
			Content: []byte{
				104, 101, 108, 108, 111,
			},
		},
	})

	require.NoError(t, err)
	require.NotNil(t, attachmentOne)

	// Create attachmentTwo by userOne
	attachmentTwo, err := ts.Service.CreateAttachment(userOneCtx, &apipb.CreateAttachmentRequest{
		Attachment: &apipb.Attachment{
			Name:     "",
			Filename: "world.txt",
			Size:     5,
			Type:     "text/plain",
			Content: []byte{
				119, 111, 114, 108, 100,
			},
		},
	})

	require.NoError(t, err)
	require.NotNil(t, attachmentTwo)

	// Create memoOne with two attachments by userOne
	memoOne, err := ts.Service.CreateMemo(userOneCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content: "Hellooo, the snippet carries the start of this memo. It runs on for a while, long enough to fill one wide row, " +
				"and is cut at a word with an ellipsis. Any words after that won't be in the snippet. And I also have two attachments.",
			Visibility: apipb.Visibility_PROTECTED,
			Attachments: []*apipb.Attachment{
				&apipb.Attachment{
					Name: attachmentOne.Name,
				},
				&apipb.Attachment{
					Name: attachmentTwo.Name,
				},
			},
		},
	})

	require.NoError(t, err)
	require.NotNil(t, memoOne)

	// Create memoTwo by userTwo referencing memoOne
	memoTwo, err := ts.Service.CreateMemo(userTwoCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This is a memo reminding you to check the attachment attached to memoOne. I have referenced the memo below.⬇️",
			Visibility: apipb.Visibility_PROTECTED,
			Relations: []*apipb.MemoRelation{
				&apipb.MemoRelation{
					RelatedMemo: &apipb.MemoRelation_MemoRef{
						Name: memoOne.Name,
					},
					Type: apipb.MemoRelation_REFERENCE,
				},
			},
		},
	})

	require.NoError(t, err)
	require.NotNil(t, memoTwo)

	// Create memoThree by userOne
	memoThree, err := ts.Service.CreateMemo(userOneCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This is a very popular memo. I have 2 reactions!",
			Visibility: apipb.Visibility_PROTECTED,
		},
	})

	require.NoError(t, err)
	require.NotNil(t, memoThree)

	// Create reaction from userOne on memoThree
	reactionOne, err := ts.Service.UpsertMemoReaction(userOneCtx, &apipb.UpsertMemoReactionRequest{
		Parent: memoThree.Name,
		Reaction: &apipb.Reaction{
			ReactionType: "❤️",
		},
	})

	require.NoError(t, err)
	require.NotNil(t, reactionOne)

	// Create reaction from userTwo on memoThree
	reactionTwo, err := ts.Service.UpsertMemoReaction(userTwoCtx, &apipb.UpsertMemoReactionRequest{
		Parent: memoThree.Name,
		Reaction: &apipb.Reaction{
			ReactionType: "👍",
		},
	})

	require.NoError(t, err)
	require.NotNil(t, reactionTwo)

	memos, err := ts.Service.ListMemos(userOneCtx, &apipb.ListMemosRequest{PageSize: 10})

	require.NoError(t, err)
	require.NotNil(t, memos)
	require.Equal(t, 3, len(memos.Memos))

	// ///////////////
	// VERIFY MEMO ONE
	// ///////////////
	memoOneResIdx := slices.IndexFunc(memos.Memos, func(m *apipb.Memo) bool { return m.GetName() == memoOne.GetName() })
	require.NotEqual(t, memoOneResIdx, -1)

	memoOneRes := memos.Memos[memoOneResIdx]
	require.NotNil(t, memoOneRes)

	require.Equal(t, fmt.Sprintf("users/%s", userOne.Username), memoOneRes.GetCreator())
	require.Equal(t, apipb.Visibility_PROTECTED, memoOneRes.GetVisibility())
	require.Equal(t, memoOne.Content, memoOneRes.GetContent())
	snippetText, cut := strings.CutSuffix(memoOneRes.GetSnippet(), "…")
	require.True(t, cut, "memoOne's content is snipped past the snippet limit")
	require.True(t, strings.HasPrefix(memoOne.Content, snippetText+" "), "the snippet is cut at a word")
	require.Greater(t, len(snippetText), 64)
	require.LessOrEqual(t, len(snippetText), 160)
	require.Len(t, memoOneRes.Attachments, 2)
	require.Len(t, memoOneRes.Relations, 1)
	require.Empty(t, memoOneRes.Reactions)

	// verify memoOne's attachments
	// attachment one
	attachmentOneResIdx := slices.IndexFunc(memoOneRes.Attachments, func(a *apipb.Attachment) bool { return a.GetName() == attachmentOne.GetName() })
	require.NotEqual(t, attachmentOneResIdx, -1)

	attachmentOneRes := memoOneRes.Attachments[attachmentOneResIdx]
	require.NotNil(t, attachmentOneRes)

	require.Equal(t, attachmentOne.GetName(), attachmentOneRes.GetName())
	require.Equal(t, attachmentOne.GetContent(), attachmentOneRes.GetContent())

	// attachment two
	attachmentTwoResIdx := slices.IndexFunc(memoOneRes.Attachments, func(a *apipb.Attachment) bool { return a.GetName() == attachmentTwo.GetName() })
	require.NotEqual(t, attachmentTwoResIdx, -1)

	attachmentTwoRes := memoOneRes.Attachments[attachmentTwoResIdx]
	require.NotNil(t, attachmentTwoRes)
	require.Equal(t, attachmentTwo.GetName(), attachmentTwoRes.GetName())

	require.Equal(t, attachmentTwo.GetName(), attachmentTwoRes.GetName())
	require.Equal(t, attachmentTwo.GetContent(), attachmentTwoRes.GetContent())

	// verify memoOne's relations
	require.Len(t, memoOneRes.Relations, 1)
	memoOneExpectedRelation := &apipb.MemoRelation{
		Memo:        &apipb.MemoRelation_MemoRef{Name: memoTwo.GetName()},
		RelatedMemo: &apipb.MemoRelation_MemoRef{Name: memoOne.GetName()},
	}
	require.Equal(t, memoOneExpectedRelation.Memo.GetName(), memoOneRes.Relations[0].Memo.GetName())
	require.Equal(t, memoOneExpectedRelation.RelatedMemo.GetName(), memoOneRes.Relations[0].RelatedMemo.GetName())

	// ///////////////
	// VERIFY MEMO TWO
	// ///////////////
	memoTwoResIdx := slices.IndexFunc(memos.Memos, func(m *apipb.Memo) bool { return m.GetName() == memoTwo.GetName() })
	require.NotEqual(t, memoTwoResIdx, -1)

	memoTwoRes := memos.Memos[memoTwoResIdx]
	require.NotNil(t, memoTwoRes)

	require.Equal(t, fmt.Sprintf("users/%s", userTwo.Username), memoTwoRes.GetCreator())
	require.Equal(t, apipb.Visibility_PROTECTED, memoTwoRes.GetVisibility())
	require.Equal(t, memoTwo.Content, memoTwoRes.GetContent())
	require.Empty(t, memoTwoRes.Attachments)
	require.Len(t, memoTwoRes.Relations, 1)
	require.Empty(t, memoTwoRes.Reactions)

	// verify memoTwo's relations
	require.Len(t, memoTwoRes.Relations, 1)
	memoTwoExpectedRelation := &apipb.MemoRelation{
		Memo:        &apipb.MemoRelation_MemoRef{Name: memoTwo.GetName()},
		RelatedMemo: &apipb.MemoRelation_MemoRef{Name: memoOne.GetName()},
	}
	require.Equal(t, memoTwoExpectedRelation.Memo.GetName(), memoTwoRes.Relations[0].Memo.GetName())
	require.Equal(t, memoTwoExpectedRelation.RelatedMemo.GetName(), memoTwoRes.Relations[0].RelatedMemo.GetName())

	// ///////////////
	// VERIFY MEMO THREE
	// ///////////////
	memoThreeResIdx := slices.IndexFunc(memos.Memos, func(m *apipb.Memo) bool { return m.GetName() == memoThree.GetName() })
	require.NotEqual(t, memoThreeResIdx, -1)

	memoThreeRes := memos.Memos[memoThreeResIdx]
	require.NotNil(t, memoThreeRes)

	require.Equal(t, fmt.Sprintf("users/%s", userOne.Username), memoThreeRes.GetCreator())
	require.Equal(t, apipb.Visibility_PROTECTED, memoThreeRes.GetVisibility())
	require.Equal(t, memoThree.Content, memoThreeRes.GetContent())
	require.Empty(t, memoThreeRes.Attachments)
	require.Empty(t, memoThreeRes.Relations)
	require.Len(t, memoThreeRes.Reactions, 2)

	// verify memoThree's reactions
	require.Len(t, memoThreeRes.Reactions, 2)
	// userOne's reaction
	userOneReactionIdx := slices.IndexFunc(memoThreeRes.Reactions, func(r *apipb.Reaction) bool { return r.GetCreator() == fmt.Sprintf("users/%s", userOne.Username) })
	require.NotEqual(t, userOneReactionIdx, -1)

	userOneReaction := memoThreeRes.Reactions[userOneReactionIdx]
	require.NotNil(t, userOneReaction)
	require.Equal(t, "❤️", userOneReaction.ReactionType)

	// userTwo's reaction
	userTwoReactionIdx := slices.IndexFunc(memoThreeRes.Reactions, func(r *apipb.Reaction) bool { return r.GetCreator() == fmt.Sprintf("users/%s", userTwo.Username) })
	require.NotEqual(t, userTwoReactionIdx, -1)

	userTwoReaction := memoThreeRes.Reactions[userTwoReactionIdx]
	require.NotNil(t, userTwoReaction)
	require.Equal(t, "👍", userTwoReaction.ReactionType)
}

func TestListMemosSummaryView(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	attachment, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
		Attachment: &apipb.Attachment{Filename: "hello.txt", Type: "text/plain", Content: []byte("hello")},
	})
	require.NoError(t, err)
	target, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "target", Visibility: apipb.Visibility_PRIVATE},
	})
	require.NoError(t, err)
	memo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:     "# Trip\n\nPack the bags #travel\n\n- [ ] passport",
			Visibility:  apipb.Visibility_PROTECTED,
			Pinned:      true,
			Location:    &apipb.Location{Placeholder: "Kyoto", Latitude: 35, Longitude: 135},
			Attachments: []*apipb.Attachment{{Name: attachment.Name}},
			Relations: []*apipb.MemoRelation{{
				RelatedMemo: &apipb.MemoRelation_MemoRef{Name: target.Name},
				Type:        apipb.MemoRelation_REFERENCE,
			}},
		},
	})
	require.NoError(t, err)
	_, err = ts.Service.UpsertMemoReaction(userCtx, &apipb.UpsertMemoReactionRequest{
		Parent:   memo.Name,
		Reaction: &apipb.Reaction{ReactionType: "👍"},
	})
	require.NoError(t, err)
	_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "a comment", Visibility: apipb.Visibility_PRIVATE, Parent: &memo.Name},
	})
	require.NoError(t, err)

	list := func(view apipb.MemoResponseView) *apipb.Memo {
		response, err := ts.Service.ListMemos(userCtx, &apipb.ListMemosRequest{
			Filter: fmt.Sprintf("name == %q", memo.Name),
			View:   view,
		})
		require.NoError(t, err)
		require.Len(t, response.Memos, 1)
		return response.Memos[0]
	}

	full := list(apipb.MemoResponseView_MEMO_RESPONSE_VIEW_FULL)
	require.Equal(t, memo.Content, full.Content)
	require.Len(t, full.Attachments, 1)
	require.Len(t, full.Relations, 1)
	require.Len(t, full.Reactions, 1)
	require.True(t, proto.Equal(full, list(apipb.MemoResponseView_MEMO_RESPONSE_VIEW_UNSPECIFIED)), "the full view is the default")

	want := proto.CloneOf(full)
	want.Content = ""
	want.Attachments = nil
	want.Relations = nil
	want.Reactions = nil
	summary := list(apipb.MemoResponseView_MEMO_RESPONSE_VIEW_SUMMARY)
	require.True(t, proto.Equal(want, summary), "want %v, got %v", want, summary)
	require.Contains(t, summary.Snippet, "Pack the bags")
	require.Equal(t, int32(1), summary.CommentCount)
}

func TestListMemosTimeOrderBy(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateHostUser(ctx, "time-order-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	memoEarlyCreateLateUpdate, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "early create late update",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)),
			UpdateTime: timestamppb.New(time.Date(2020, 1, 3, 0, 0, 0, 0, time.UTC)),
		},
	})
	require.NoError(t, err)
	memoMiddleCreateEarlyUpdate, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "middle create early update",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(time.Date(2020, 1, 2, 0, 0, 0, 0, time.UTC)),
			UpdateTime: timestamppb.New(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)),
		},
	})
	require.NoError(t, err)
	memoLateCreateMiddleUpdate, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "late create middle update",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(time.Date(2020, 1, 3, 0, 0, 0, 0, time.UTC)),
			UpdateTime: timestamppb.New(time.Date(2020, 1, 2, 0, 0, 0, 0, time.UTC)),
		},
	})
	require.NoError(t, err)

	tests := []struct {
		name      string
		orderBy   string
		wantNames []string
	}{
		{
			name:    "default create time",
			orderBy: "",
			wantNames: []string{
				memoLateCreateMiddleUpdate.Name,
				memoMiddleCreateEarlyUpdate.Name,
				memoEarlyCreateLateUpdate.Name,
			},
		},
		{
			name:    "explicit create time",
			orderBy: "create_time desc",
			wantNames: []string{
				memoLateCreateMiddleUpdate.Name,
				memoMiddleCreateEarlyUpdate.Name,
				memoEarlyCreateLateUpdate.Name,
			},
		},
		{
			name:    "explicit update time",
			orderBy: "update_time desc",
			wantNames: []string{
				memoEarlyCreateLateUpdate.Name,
				memoLateCreateMiddleUpdate.Name,
				memoMiddleCreateEarlyUpdate.Name,
			},
		},
		{
			name:    "pinned with explicit create time",
			orderBy: "pinned desc, create_time desc",
			wantNames: []string{
				memoLateCreateMiddleUpdate.Name,
				memoMiddleCreateEarlyUpdate.Name,
				memoEarlyCreateLateUpdate.Name,
			},
		},
		{
			name:    "explicit create time ascending",
			orderBy: "create_time asc",
			wantNames: []string{
				memoEarlyCreateLateUpdate.Name,
				memoMiddleCreateEarlyUpdate.Name,
				memoLateCreateMiddleUpdate.Name,
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			resp, err := ts.Service.ListMemos(userCtx, &apipb.ListMemosRequest{
				PageSize: 10,
				OrderBy:  test.orderBy,
			})
			require.NoError(t, err)
			require.Len(t, resp.Memos, len(test.wantNames))

			gotNames := make([]string, 0, len(resp.Memos))
			for _, memo := range resp.Memos {
				gotNames = append(gotNames, memo.Name)
			}
			require.Equal(t, test.wantNames, gotNames)
		})
	}

	_, err = ts.Service.ListMemos(userCtx, &apipb.ListMemosRequest{
		PageSize: 10,
		OrderBy:  "display_time desc",
	})
	require.Error(t, err)
}

func TestListMemosSkipsReactionsWithMissingCreators(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "memo-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	reactor, err := ts.CreateRegularUser(ctx, "memo-reactor")
	require.NoError(t, err)
	reactorCtx := ts.CreateUserContext(ctx, reactor.ID)

	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "memo with orphan reaction",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	_, err = ts.Service.UpsertMemoReaction(reactorCtx, &apipb.UpsertMemoReactionRequest{
		Parent: memo.Name,
		Reaction: &apipb.Reaction{
			ReactionType: "👍",
		},
	})
	require.NoError(t, err)

	_, err = ts.Store.DeleteUser(ctx, &store.DeleteUser{ID: reactor.ID})
	require.NoError(t, err)

	resp, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 10})
	require.NoError(t, err)
	require.Len(t, resp.Memos, 1)
	require.Equal(t, memo.Name, resp.Memos[0].Name)
	require.Empty(t, resp.Memos[0].Reactions)
}

func TestListMemosSkipsMemosWithMissingCreators(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "memo-visible-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	orphanCreator, err := ts.CreateRegularUser(ctx, "memo-orphan-creator")
	require.NoError(t, err)
	orphanCtx := ts.CreateUserContext(ctx, orphanCreator.ID)

	ownerMemo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "owner memo",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)

	_, err = ts.Service.CreateMemo(orphanCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "orphan memo",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	_, err = ts.Store.DeleteUser(ctx, &store.DeleteUser{ID: orphanCreator.ID})
	require.NoError(t, err)

	resp, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 10})
	require.NoError(t, err)
	require.Len(t, resp.Memos, 1)
	require.Equal(t, ownerMemo.Name, resp.Memos[0].Name)
}

func TestListCommentsSkipsCommentsWithMissingCreators(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	commenter, err := ts.CreateRegularUser(ctx, "comment-orphan")
	require.NoError(t, err)
	commenterCtx := ts.CreateUserContext(ctx, commenter.ID)

	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "memo with comment",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	_, err = ts.Service.CreateMemo(commenterCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(memo.Name),
			Content:    "comment to orphan",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	_, err = ts.Store.DeleteUser(ctx, &store.DeleteUser{ID: commenter.ID})
	require.NoError(t, err)

	resp, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\""})
	require.NoError(t, err)
	require.Empty(t, resp.Memos)
}

func TestCreateCommentRejectsSelfReference(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-self-reference-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "comment context", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)

	_, err = ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo:   &apipb.Memo{Parent: new(memo.Name), Content: "self reference", Visibility: apipb.Visibility_PUBLIC},
		MemoId: memo.Name[len("memos/"):],
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err))
	comments, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\""})
	require.NoError(t, err)
	require.Empty(t, comments.Memos)
}

func TestInstanceAdminMemoContentEdit(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "edit-owner")
	require.NoError(t, err)
	admin, err := ts.CreateHostUser(ctx, "edit-admin")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "Original",
		Visibility: apipb.Visibility_PROTECTED,
		UpdateTime: timestamppb.New(time.Unix(100, 0)),
	}})
	require.NoError(t, err)

	updated, err := ts.Service.UpdateMemo(ts.CreateUserContext(ctx, admin.ID), &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Content: "Edited for @" + owner.Username},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	require.Equal(t, memo.Creator, updated.Creator)
	require.Equal(t, memo.CreateTime.AsTime(), updated.CreateTime.AsTime())
	require.Equal(t, memo.UpdateTime.AsTime(), updated.UpdateTime.AsTime(), "content alone preserves update_time")

	inbox, err := ts.Service.ListUserNotifications(ownerCtx, &apipb.ListUserNotificationsRequest{Parent: memo.Creator})
	require.NoError(t, err)
	require.Len(t, inbox.Notifications, 1)
	require.Equal(t, "users/"+admin.Username, inbox.Notifications[0].Sender)
	require.Equal(t, memo.Name, inbox.Notifications[0].GetMemoMention().GetMemo())
}

func TestSpaceAdminsCanManageSharedMemos(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	editor, err := ts.CreateRegularUser(ctx, "space-memo-editor")
	require.NoError(t, err)
	member, err := ts.CreateRegularUser(ctx, "space-memo-member")
	require.NoError(t, err)
	peer, err := ts.CreateRegularUser(ctx, "space-memo-admin")
	require.NoError(t, err)
	invitee, err := ts.CreateRegularUser(ctx, "space-memo-invitee")
	require.NoError(t, err)
	editorCtx := ts.CreateUserContext(ctx, editor.ID)
	memberCtx := ts.CreateUserContext(ctx, member.ID)
	peerCtx := ts.CreateUserContext(ctx, peer.ID)
	inviteeCtx := ts.CreateUserContext(ctx, invitee.ID)

	space, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "memo-edit-space", Title: "Editing"}, editor.ID)
	require.NoError(t, err)
	_, err = ts.InviteAndAcceptSpaceMember(ctx, &store.SpaceMember{SpaceID: space.ID, UserID: member.ID, Role: store.SpaceMemberRoleUser}, editor.ID)
	require.NoError(t, err)
	_, err = ts.InviteAndAcceptSpaceMember(ctx, &store.SpaceMember{SpaceID: space.ID, UserID: peer.ID, Role: store.SpaceMemberRoleAdmin}, editor.ID)
	require.NoError(t, err)
	_, err = ts.Store.CreateSpaceInvitation(ctx, &store.SpaceInvitation{SpaceID: space.ID, UserID: invitee.ID, Role: store.SpaceMemberRoleAdmin}, editor.ID)
	require.NoError(t, err)
	other, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "memo-edit-other", Title: "Other"}, peer.ID)
	require.NoError(t, err)
	spaceName := "spaces/" + space.UID
	otherName := "spaces/" + other.UID

	createMemo := func(authorCtx context.Context, place *string, audience apipb.Visibility) *apipb.Memo {
		t.Helper()
		memo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
			Content:    "Original #original",
			Visibility: audience,
			Space:      place,
			UpdateTime: timestamppb.New(time.Unix(100, 0)),
			Location:   &apipb.Location{Placeholder: "Vienna", Latitude: 48.2, Longitude: 16.37},
		}})
		require.NoError(t, err)
		return memo
	}
	update := func(actorCtx context.Context, memo *apipb.Memo, paths ...string) (*apipb.Memo, error) {
		return ts.Service.UpdateMemo(actorCtx, &apipb.UpdateMemoRequest{Memo: memo, UpdateMask: &fieldmaskpb.FieldMask{Paths: paths}})
	}

	memberMemo := createMemo(memberCtx, &spaceName, apipb.Visibility_SPACE)
	adminMemo := createMemo(peerCtx, &spaceName, apipb.Visibility_PROTECTED)
	publicMemo := createMemo(peerCtx, &spaceName, apipb.Visibility_PUBLIC)
	for _, original := range []*apipb.Memo{memberMemo, adminMemo, publicMemo} {
		content := "Edited #edited\n\n- [x] Done"
		if original == memberMemo {
			content += "\n\n@" + member.Username
		}
		paths := []string{"content", "update_time"}
		if original == publicMemo {
			paths = []string{"content"}
		}
		updated, err := update(editorCtx, &apipb.Memo{Name: original.Name, Content: content}, paths...)
		require.NoError(t, err)
		require.Equal(t, content, updated.Content)
		require.Equal(t, original.Creator, updated.Creator)
		require.Equal(t, original.GetSpace(), updated.GetSpace())
		require.Equal(t, original.Visibility, updated.Visibility)
		require.Equal(t, original.Location.Placeholder, updated.Location.GetPlaceholder())
		require.Equal(t, []string{"edited"}, updated.Tags)
		require.True(t, updated.GetProperty().GetHasTaskList())
		if slices.Contains(paths, "update_time") {
			require.Greater(t, updated.UpdateTime.Seconds, original.UpdateTime.Seconds)
		} else {
			require.Equal(t, original.UpdateTime.AsTime(), updated.UpdateTime.AsTime(), "content alone preserves update_time")
		}
	}

	inbox, err := ts.Service.ListUserNotifications(memberCtx, &apipb.ListUserNotificationsRequest{Parent: memberMemo.Creator})
	require.NoError(t, err)
	require.Len(t, inbox.Notifications, 1)
	require.Equal(t, "users/"+editor.Username, inbox.Notifications[0].Sender)
	require.Equal(t, memberMemo.Name, inbox.Notifications[0].GetMemoMention().GetMemo())

	// A mention added by an editor is separate from the original comment notification.
	comment, err := ts.Service.CreateMemo(peerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Parent: &memberMemo.Name, Space: &spaceName, Visibility: apipb.Visibility_SPACE, Content: "Reply",
	}})
	require.NoError(t, err)
	_, err = update(editorCtx, &apipb.Memo{Name: comment.Name, Content: "Reply to @" + member.Username}, "content")
	require.NoError(t, err)
	inbox, err = ts.Service.ListUserNotifications(memberCtx, &apipb.ListUserNotificationsRequest{Parent: memberMemo.Creator})
	require.NoError(t, err)
	require.True(t, slices.ContainsFunc(inbox.Notifications, func(n *apipb.UserNotification) bool {
		return n.Sender == "users/"+editor.Username && n.GetMemoMention().GetMemo() == comment.Name
	}))

	privateMemo := createMemo(peerCtx, &spaceName, apipb.Visibility_PRIVATE)
	archived := createMemo(peerCtx, &spaceName, apipb.Visibility_SPACE)
	_, err = update(peerCtx, &apipb.Memo{Name: archived.Name, State: apipb.State_ARCHIVED}, "state")
	require.NoError(t, err)
	unassigned := createMemo(peerCtx, nil, apipb.Visibility_PUBLIC)
	otherMemo := createMemo(peerCtx, &otherName, apipb.Visibility_PUBLIC)
	for _, target := range []*apipb.Memo{privateMemo, archived, unassigned, otherMemo} {
		_, err := update(editorCtx, &apipb.Memo{Name: target.Name, Content: "must not commit"}, "content")
		require.Equal(t, codes.PermissionDenied, status.Code(err), target.Name)
	}
	for _, actorCtx := range []context.Context{memberCtx, inviteeCtx} {
		_, err := update(actorCtx, &apipb.Memo{Name: adminMemo.Name, Content: "must not commit"}, "content")
		require.Equal(t, codes.PermissionDenied, status.Code(err))
	}
	updated, err := update(editorCtx, &apipb.Memo{
		Name: adminMemo.Name, Content: "Revised #tag", Visibility: apipb.Visibility_PUBLIC, Pinned: true,
		CreateTime: timestamppb.New(time.Unix(101, 0)), UpdateTime: timestamppb.New(time.Unix(102, 0)), Location: &apipb.Location{Placeholder: "Singapore"},
	}, "content", "location", "pinned", "visibility", "create_time", "update_time")
	require.NoError(t, err)
	require.Equal(t, adminMemo.Creator, updated.Creator)
	require.Equal(t, "Singapore", updated.Location.GetPlaceholder())
	require.Equal(t, []string{"tag"}, updated.Tags)
	require.True(t, updated.Pinned)
	require.Equal(t, apipb.Visibility_PUBLIC, updated.Visibility)
	require.Equal(t, int64(101), updated.CreateTime.Seconds)
	require.Equal(t, int64(102), updated.UpdateTime.Seconds)

	_, err = ts.Service.SetMemoRelations(editorCtx, &apipb.SetMemoRelationsRequest{Name: adminMemo.Name, Relations: []*apipb.MemoRelation{{
		RelatedMemo: &apipb.MemoRelation_MemoRef{Name: memberMemo.Name}, Type: apipb.MemoRelation_REFERENCE,
	}}})
	require.NoError(t, err)
	upload := func(actor context.Context, memo *string) *apipb.Attachment {
		t.Helper()
		file, err := ts.Service.CreateAttachment(actor, &apipb.CreateAttachmentRequest{
			Attachment: &apipb.Attachment{Filename: "note.txt", Type: "text/plain", Content: []byte("text"), Size: 4, Memo: memo},
		})
		require.NoError(t, err)
		return file
	}
	upload(peerCtx, &adminMemo.Name)
	unbound := upload(peerCtx, nil)
	_, err = ts.Service.SetMemoAttachments(editorCtx, &apipb.SetMemoAttachmentsRequest{Name: adminMemo.Name, Attachments: []*apipb.Attachment{unbound}})
	require.Equal(t, codes.NotFound, status.Code(err))
	own := upload(editorCtx, nil)
	_, err = ts.Service.SetMemoAttachments(editorCtx, &apipb.SetMemoAttachmentsRequest{Name: adminMemo.Name, Attachments: []*apipb.Attachment{own}})
	require.NoError(t, err)
	upload(editorCtx, &adminMemo.Name)
	stored, err := ts.Service.GetMemo(peerCtx, &apipb.GetMemoRequest{Name: adminMemo.Name})
	require.NoError(t, err)
	require.Len(t, stored.Attachments, 2)
	require.Len(t, stored.Relations, 1)

	_, err = ts.Service.CreateMemoShare(editorCtx, &apipb.CreateMemoShareRequest{Parent: memberMemo.Name})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	share, err := ts.Service.CreateMemoShare(editorCtx, &apipb.CreateMemoShareRequest{Parent: adminMemo.Name})
	require.NoError(t, err)
	_, err = update(editorCtx, &apipb.Memo{Name: adminMemo.Name, Visibility: apipb.Visibility_SPACE}, "visibility")
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	require.Len(t, status.Convert(err).Details(), 1)
	info, ok := status.Convert(err).Details()[0].(*errdetails.ErrorInfo)
	require.True(t, ok)
	require.Equal(t, "MEMO_SHARE_CONFLICT", info.GetReason())
	require.Equal(t, "memos.api", info.GetDomain())
	shares, err := ts.Service.ListMemoShares(editorCtx, &apipb.ListMemoSharesRequest{Parent: adminMemo.Name})
	require.NoError(t, err)
	require.Len(t, shares.MemoShares, 1)
	_, err = ts.Service.DeleteMemoShare(editorCtx, &apipb.DeleteMemoShareRequest{Name: share.Name})
	require.NoError(t, err)

	// The share remains a separate credential when the editor's role stops granting access.
	share, err = ts.Service.CreateMemoShare(editorCtx, &apipb.CreateMemoShareRequest{Parent: adminMemo.Name})
	require.NoError(t, err)
	for path, patch := range map[string]*apipb.Memo{
		"state":      {Name: publicMemo.Name, State: apipb.State_ARCHIVED},
		"visibility": {Name: adminMemo.Name, Visibility: apipb.Visibility_PRIVATE},
	} {
		result, err := update(editorCtx, patch, path)
		require.NoError(t, err)
		require.Equal(t, patch.Name, result.Name)
		require.Empty(t, result.Content)
		_, err = ts.Service.DeleteMemo(editorCtx, &apipb.DeleteMemoRequest{Name: patch.Name})
		require.Equal(t, codes.PermissionDenied, status.Code(err))
	}
	_, err = ts.Service.ListMemoShares(editorCtx, &apipb.ListMemoSharesRequest{Parent: adminMemo.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	token := strings.TrimPrefix(share.Name, adminMemo.Name+"/shares/")
	shared, err := ts.Service.GetSharedMemo(ctx, &apipb.GetSharedMemoRequest{ShareToken: token})
	require.NoError(t, err)
	require.Equal(t, adminMemo.Name, shared.Name)
	_, err = ts.Service.DeleteMemoShare(peerCtx, &apipb.DeleteMemoShareRequest{Name: share.Name})
	require.NoError(t, err)

	_, err = ts.Service.DeleteMemo(editorCtx, &apipb.DeleteMemoRequest{Name: memberMemo.Name})
	require.NoError(t, err)
	_, err = ts.Service.GetMemo(peerCtx, &apipb.GetMemoRequest{Name: comment.Name})
	require.Equal(t, codes.NotFound, status.Code(err))
}

func TestUpdateMemoPlacementAndAudienceContract(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	sourceAdmin, err := ts.CreateRegularUser(ctx, "placement-source-admin")
	require.NoError(t, err)
	author, err := ts.CreateRegularUser(ctx, "placement-author")
	require.NoError(t, err)
	sourceAdminCtx := ts.CreateUserContext(ctx, sourceAdmin.ID)
	authorCtx := ts.CreateUserContext(ctx, author.ID)

	source, err := ts.Service.CreateSpace(sourceAdminCtx, &apipb.CreateSpaceRequest{
		SpaceId: "placement-source",
		Space:   &apipb.Space{Title: "Placement Source"},
	})
	require.NoError(t, err)
	target, err := ts.Service.CreateSpace(authorCtx, &apipb.CreateSpaceRequest{
		SpaceId: "placement-target",
		Space:   &apipb.Space{Title: "Placement Target"},
	})
	require.NoError(t, err)
	invitation, err := ts.Service.CreateSpaceInvitation(sourceAdminCtx, &apipb.CreateSpaceInvitationRequest{
		Parent: source.Name,
		SpaceInvitation: &apipb.SpaceInvitation{
			Invitee: "users/" + author.Username,
			Role:    apipb.SpaceMember_USER,
		},
	})
	require.NoError(t, err)
	_, err = ts.Service.AcceptSpaceInvitation(authorCtx, &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)

	protectedMemo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "assign without audience change", Visibility: apipb.Visibility_PROTECTED,
	}})
	require.NoError(t, err)
	sourceName := source.Name
	protectedMemo, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: protectedMemo.Name, Space: &sourceName},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.NoError(t, err)
	require.Equal(t, source.Name, protectedMemo.GetSpace())
	require.Equal(t, apipb.Visibility_PROTECTED, protectedMemo.Visibility, "assigning must preserve the memo audience")

	_, err = ts.Service.UpdateMemo(sourceAdminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: protectedMemo.Name},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.NoError(t, err)
	protectedMemo, err = ts.Service.GetMemo(authorCtx, &apipb.GetMemoRequest{Name: protectedMemo.Name})
	require.NoError(t, err)
	require.Empty(t, protectedMemo.GetSpace())
	_, err = ts.Service.DeleteMemo(sourceAdminCtx, &apipb.DeleteMemoRequest{Name: protectedMemo.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))

	unassigned, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "unassigned", Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	_, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: unassigned.Name, Visibility: apipb.Visibility_SPACE},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"visibility"}},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err), "SPACE visibility requires an assigned Space")

	spaceMembersMemo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "members audience", Visibility: apipb.Visibility_SPACE, Space: &sourceName,
	}})
	require.NoError(t, err)
	targetName := target.Name
	_, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: spaceMembersMemo.Name, Space: &targetName},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err), "moving SPACE visibility requires an explicit audience confirmation")
	_, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: spaceMembersMemo.Name},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err), "unassigning SPACE visibility requires a replacement audience")
	spaceMembersMemo, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: spaceMembersMemo.Name, Visibility: apipb.Visibility_PRIVATE},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space", "visibility"}},
	})
	require.NoError(t, err)
	require.Nil(t, spaceMembersMemo.Space)
	require.Equal(t, apipb.Visibility_PRIVATE, spaceMembersMemo.Visibility)

	moveMemo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "move original", Visibility: apipb.Visibility_PUBLIC, Space: &sourceName,
	}})
	require.NoError(t, err)
	withdrawMemo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "withdraw original", Visibility: apipb.Visibility_PUBLIC, Space: &sourceName,
	}})
	require.NoError(t, err)
	membersOnlyMemo, err := ts.Service.CreateMemo(authorCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "members only", Visibility: apipb.Visibility_SPACE, Space: &sourceName,
	}})
	require.NoError(t, err)
	_, err = ts.Service.DeleteSpaceMember(sourceAdminCtx, &apipb.DeleteSpaceMemberRequest{
		Name: source.Name + "/members/" + author.Username,
	})
	require.NoError(t, err)
	_, err = ts.Service.GetMemo(authorCtx, &apipb.GetMemoRequest{Name: membersOnlyMemo.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "the author loses SPACE audience read access after leaving the Space")

	_, err = ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: moveMemo.Name, Space: &targetName, Content: "smuggled content"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space", "content"}},
	})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "a removed author cannot smuggle content into a lifecycle move")
	unchangedMove, err := ts.Service.GetMemo(authorCtx, &apipb.GetMemoRequest{Name: moveMemo.Name})
	require.NoError(t, err)
	require.Equal(t, "move original", unchangedMove.Content)
	require.Equal(t, source.Name, unchangedMove.GetSpace())

	moved, err := ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: moveMemo.Name, Space: &targetName},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.NoError(t, err)
	require.Equal(t, target.Name, moved.GetSpace())
	require.Equal(t, "move original", moved.Content)
	require.Equal(t, apipb.Visibility_PUBLIC, moved.Visibility)

	withdrawn, err := ts.Service.UpdateMemo(authorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: withdrawMemo.Name},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"space"}},
	})
	require.NoError(t, err)
	require.Nil(t, withdrawn.Space)
	require.Equal(t, "withdraw original", withdrawn.Content)
	require.Equal(t, apipb.Visibility_PUBLIC, withdrawn.Visibility)
}

func TestListCommentsPaginates(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-page-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "memo with paged comments",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	for i := range 3 {
		_, err = ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
			Memo: &apipb.Memo{
				Parent:     new(memo.Name),
				Content:    fmt.Sprintf("comment %d", i),
				Visibility: apipb.Visibility_PUBLIC,
			},
		})
		require.NoError(t, err)
	}

	firstPage, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\"", PageSize: 2})
	require.NoError(t, err)
	require.Len(t, firstPage.Memos, 2)
	require.NotEmpty(t, firstPage.NextPageToken)

	secondPage, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\"", PageToken: firstPage.NextPageToken})
	require.NoError(t, err)
	require.Len(t, secondPage.Memos, 1)
	require.Empty(t, secondPage.NextPageToken)
}

func TestListCommentsFiltersArchivedBeforePagination(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-archive-page-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "memo with archived comments",
		Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)

	comments := make([]*apipb.Memo, 0, 5)
	for i := range 5 {
		comment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
			Memo: &apipb.Memo{Parent: new(memo.Name), Content: fmt.Sprintf("comment %d", i)},
		})
		require.NoError(t, err)
		comments = append(comments, comment)
	}
	for _, comment := range comments[3:] {
		_, err := ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: comment.Name, State: apipb.State_ARCHIVED},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
		})
		require.NoError(t, err)
	}

	firstPage, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\"", PageSize: 2})
	require.NoError(t, err)
	require.Len(t, firstPage.Memos, 2)
	require.NotEmpty(t, firstPage.NextPageToken)
	secondPage, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + memo.Name + "\"", PageToken: firstPage.NextPageToken})
	require.NoError(t, err)
	require.Len(t, secondPage.Memos, 1)
	require.Empty(t, secondPage.NextPageToken)
}

func TestUpdateMemoRejectsUnknownState(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "state-owner")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	memo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{Content: "archived memo"}})
	require.NoError(t, err)
	_, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.NoError(t, err)

	// The REST gateway decodes a misspelled enum name as the zero value.
	for _, state := range []apipb.State{apipb.State_STATE_UNSPECIFIED, apipb.State(99)} {
		_, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: memo.Name, Content: "changed", State: state},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content", "state"}},
		})
		require.Equal(t, codes.InvalidArgument, status.Code(err), state)

		stored, err := ts.Service.GetMemo(userCtx, &apipb.GetMemoRequest{Name: memo.Name})
		require.NoError(t, err)
		require.Equal(t, apipb.State_ARCHIVED, stored.State, state)
		require.Equal(t, "archived memo", stored.Content, state)
	}
}

func TestMemoCommentKeepsIndependentVisibilityAndAllowsAudienceUpdates(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "private-comment-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "private parent",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)

	comment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(parent.Name),
			Content:    "client requested public comment",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)
	require.Equal(t, apipb.Visibility_PUBLIC, comment.Visibility)

	_, err = ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo: &apipb.Memo{
			Name:       comment.Name,
			Visibility: apipb.Visibility_PROTECTED,
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"visibility"}},
	})
	require.NoError(t, err)

	updatedComment, err := ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: comment.Name})
	require.NoError(t, err)
	require.Equal(t, apipb.Visibility_PROTECTED, updatedComment.Visibility)

	unchangedParent, err := ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: parent.Name})
	require.NoError(t, err)
	require.Equal(t, apipb.Visibility_PRIVATE, unchangedParent.Visibility)
}

func TestCreateCommentDoesNotRevealArchivedPrivateMemo(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "archived-comment-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	other, err := ts.CreateRegularUser(ctx, "archived-comment-other")
	require.NoError(t, err)
	otherCtx := ts.CreateUserContext(ctx, other.ID)
	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "archived private parent",
		Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	_, err = ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: parent.Name, State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.NoError(t, err)

	_, err = ts.Service.CreateMemo(otherCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(parent.Name), Content: "should not reveal parent state"},
	})
	require.Equal(t, codes.NotFound, status.Code(err))

	_, err = ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(parent.Name), Content: "owner still cannot comment"},
	})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
}

func TestGetMemoCommentUsesMemoLocalReadAccessAndConcealsContext(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "legacy-comment-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	other, err := ts.CreateRegularUser(ctx, "legacy-comment-other")
	require.NoError(t, err)
	otherCtx := ts.CreateUserContext(ctx, other.ID)

	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "private parent for legacy comment",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)

	createdComment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(parent.Name),
			Content:    "public comment with private context",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	commentName := createdComment.Name
	publicComment, err := ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: commentName})
	require.NoError(t, err)
	require.Equal(t, parent.Name, publicComment.GetParent(), "parent identity remains available without granting access")

	otherComment, err := ts.Service.GetMemo(otherCtx, &apipb.GetMemoRequest{Name: commentName})
	require.NoError(t, err)
	require.Equal(t, parent.Name, otherComment.GetParent(), "parent identity is independent of parent readability")

	comment, err := ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: commentName})
	require.NoError(t, err)
	require.Equal(t, parent.Name, comment.GetParent())

	// Listing by parent applies each comment's own audience, exactly as a direct
	// read does; it neither requires nor grants access to the parent.
	for _, viewer := range []context.Context{ctx, otherCtx, ownerCtx} {
		comments, err := ts.Service.ListMemos(viewer, &apipb.ListMemosRequest{Filter: "parent == \"" + parent.Name + "\""})
		require.NoError(t, err)
		require.Len(t, comments.Memos, 1)
		require.Equal(t, commentName, comments.Memos[0].Name)
	}
}

func TestAssignedMemoCommentListingUsesMemoLocalReadAccess(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "assigned-comment-owner")
	require.NoError(t, err)
	member, err := ts.CreateRegularUser(ctx, "assigned-comment-member")
	require.NoError(t, err)
	outsider, err := ts.CreateRegularUser(ctx, "assigned-comment-outsider")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	memberCtx := ts.CreateUserContext(ctx, member.ID)
	outsiderCtx := ts.CreateUserContext(ctx, outsider.ID)

	space, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "assigned-comment-space", Title: "Assigned comments"}, owner.ID)
	require.NoError(t, err)
	_, err = ts.InviteAndAcceptSpaceMember(ctx, &store.SpaceMember{
		SpaceID: space.ID,
		UserID:  member.ID,
		Role:    store.SpaceMemberRoleAdmin,
	}, owner.ID)
	require.NoError(t, err)
	contextMemo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "assigned public comment context",
		Visibility: apipb.Visibility_PUBLIC,
		Space:      new("spaces/" + space.UID),
	}})
	require.NoError(t, err)
	comment, err := ts.Service.CreateMemo(memberCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(contextMemo.Name),
			Content:    "public independently readable comment",
			Visibility: apipb.Visibility_PUBLIC,
		},
	})
	require.NoError(t, err)

	comments, err := ts.Service.ListMemos(memberCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + contextMemo.Name + "\""})
	require.NoError(t, err)
	require.Len(t, comments.Memos, 1)
	require.Equal(t, comment.Name, comments.Memos[0].Name)

	comments, err = ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{Filter: "parent == \"" + contextMemo.Name + "\""})
	require.NoError(t, err)
	require.Len(t, comments.Memos, 1, "anonymous access follows the PUBLIC context and comment audiences")
	comments, err = ts.Service.ListMemos(outsiderCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + contextMemo.Name + "\""})
	require.NoError(t, err)
	require.Len(t, comments.Memos, 1, "Space placement adds no read gate for a signed-in non-member")
	directComment, err := ts.Service.GetMemo(outsiderCtx, &apipb.GetMemoRequest{Name: comment.Name})
	require.NoError(t, err, "the comment memo remains independently readable")
	require.Equal(t, contextMemo.Name, directComment.GetParent(), "two-endpoint relation projection remains memo-local")

	require.NoError(t, ts.Store.DeleteSpaceMember(ctx, &store.DeleteSpaceMember{SpaceID: space.ID, UserID: owner.ID}, owner.ID))
	comments, err = ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{Filter: "parent == \"" + contextMemo.Name + "\""})
	require.NoError(t, err)
	require.Len(t, comments.Memos, 1, "the removed author still reads PUBLIC memos through their audience")
}

func TestMemoCommentDoesNotFollowParentVisibilityChanges(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "dynamic-comment-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content:    "initially private",
		Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	comment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(parent.Name), Content: "independently private"},
	})
	require.NoError(t, err)
	require.Equal(t, apipb.Visibility_PRIVATE, comment.Visibility)

	_, err = ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: parent.Name, Visibility: apipb.Visibility_PUBLIC},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"visibility"}},
	})
	require.NoError(t, err)

	_, err = ts.Service.GetMemo(ctx, &apipb.GetMemoRequest{Name: comment.Name})
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	comments, err := ts.Service.ListMemos(ctx, &apipb.ListMemosRequest{Filter: "parent == \"" + parent.Name + "\""})
	require.NoError(t, err)
	require.Empty(t, comments.Memos, "context visibility must not expand a private comment")
}

func TestFeedListsCommentsUnlessFilteredAndDeletesThemWithContext(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-feed-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	contextMemo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "context", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	comment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Parent: new(contextMemo.Name), Content: "independent comment", Visibility: apipb.Visibility_PUBLIC},
	})
	require.NoError(t, err)

	feed, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 20})
	require.NoError(t, err)
	require.Len(t, feed.Memos, 2, "comments are memos and are listed with them")

	topLevel, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 20, Filter: "parent == null"})
	require.NoError(t, err)
	require.Len(t, topLevel.Memos, 1)
	require.Equal(t, contextMemo.Name, topLevel.Memos[0].Name)
	require.Nil(t, topLevel.Memos[0].Parent)
	require.EqualValues(t, 1, topLevel.Memos[0].CommentCount)
	require.Empty(t, topLevel.Memos[0].Relations, "a comment is not a relation")

	onlyComments, err := ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 20, Filter: "parent != null"})
	require.NoError(t, err)
	require.Len(t, onlyComments.Memos, 1)
	require.Equal(t, comment.Name, onlyComments.Memos[0].Name)
	require.Equal(t, contextMemo.Name, onlyComments.Memos[0].GetParent())
	require.Zero(t, onlyComments.Memos[0].CommentCount)

	_, err = ts.Service.DeleteMemo(ownerCtx, &apipb.DeleteMemoRequest{Name: contextMemo.Name})
	require.NoError(t, err)
	_, err = ts.Service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: comment.Name})
	require.Equal(t, codes.NotFound, status.Code(err))

	feed, err = ts.Service.ListMemos(ownerCtx, &apipb.ListMemosRequest{PageSize: 20})
	require.NoError(t, err)
	require.Empty(t, feed.Memos)
}

func TestMemoCommentCountUsesEachCommentsOwnAudience(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	owner, err := ts.CreateRegularUser(ctx, "comment-count-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	other, err := ts.CreateRegularUser(ctx, "comment-count-other")
	require.NoError(t, err)
	otherCtx := ts.CreateUserContext(ctx, other.ID)

	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "counted parent", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	require.Zero(t, parent.CommentCount)
	for _, comment := range []*apipb.Memo{
		{Content: "public comment", Visibility: apipb.Visibility_PUBLIC},
		{Content: "private comment", Visibility: apipb.Visibility_PRIVATE},
	} {
		comment.Parent = new(parent.Name)
		_, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: comment})
		require.NoError(t, err)
	}
	archived, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Parent: new(parent.Name), Content: "archived comment", Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	_, err = ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: archived.Name, State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.NoError(t, err)

	for _, test := range []struct {
		name   string
		viewer context.Context
		count  int32
	}{
		{name: "the author counts their private comment", viewer: ownerCtx, count: 2},
		{name: "another user counts only what they can read", viewer: otherCtx, count: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := ts.Service.GetMemo(test.viewer, &apipb.GetMemoRequest{Name: parent.Name})
			require.NoError(t, err)
			require.Equal(t, test.count, got.CommentCount)
			require.Empty(t, got.Relations)

			listed, err := ts.Service.ListMemos(test.viewer, &apipb.ListMemosRequest{Filter: "parent == null"})
			require.NoError(t, err)
			require.Len(t, listed.Memos, 1)
			require.Equal(t, test.count, listed.Memos[0].CommentCount)

			comments, err := ts.Service.ListMemos(test.viewer, &apipb.ListMemosRequest{
				Filter: "parent == \"" + parent.Name + "\"",
			})
			require.NoError(t, err)
			require.Len(t, comments.Memos, int(test.count), "the count matches what the comment listing returns")
		})
	}
}

// TestCreateMemoWithCustomTimestamps tests that custom timestamps can be set when creating memos and comments.
// This addresses issue #5483: https://github.com/usememos/memos/issues/5483
func TestCreateMemoWithCustomTimestamps(t *testing.T) {
	ctx := context.Background()

	ts := NewTestService(t)
	defer ts.Cleanup()

	// Create a test user
	user, err := ts.CreateRegularUser(ctx, "test-user-timestamps")
	require.NoError(t, err)
	require.NotNil(t, user)

	userCtx := ts.CreateUserContext(ctx, user.ID)

	// Define custom timestamps (January 1, 2020)
	customCreateTime := time.Date(2020, 1, 1, 12, 0, 0, 0, time.UTC)
	customUpdateTime := time.Date(2020, 1, 2, 12, 0, 0, 0, time.UTC)

	// Test 1: Create a memo with custom create_time
	memoWithCreateTime, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This memo has a custom creation time",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(customCreateTime),
		},
	})
	require.NoError(t, err)
	require.NotNil(t, memoWithCreateTime)
	require.Equal(t, customCreateTime.Unix(), memoWithCreateTime.CreateTime.AsTime().Unix(), "create_time should match the custom timestamp")

	// Test 2: Create a memo with custom update_time
	memoWithUpdateTime, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This memo has a custom update time",
			Visibility: apipb.Visibility_PRIVATE,
			UpdateTime: timestamppb.New(customUpdateTime),
		},
	})
	require.NoError(t, err)
	require.NotNil(t, memoWithUpdateTime)
	require.Equal(t, customUpdateTime.Unix(), memoWithUpdateTime.UpdateTime.AsTime().Unix(), "update_time should match the custom timestamp")

	// Test 3: Create a memo with all custom timestamps
	memoWithAllTimestamps, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This memo has all custom timestamps",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(customCreateTime),
			UpdateTime: timestamppb.New(customUpdateTime),
		},
	})
	require.NoError(t, err)
	require.NotNil(t, memoWithAllTimestamps)
	require.Equal(t, customCreateTime.Unix(), memoWithAllTimestamps.CreateTime.AsTime().Unix(), "create_time should match the custom timestamp")
	require.Equal(t, customUpdateTime.Unix(), memoWithAllTimestamps.UpdateTime.AsTime().Unix(), "update_time should match the custom timestamp")

	// Test 4: Create a comment (memo relation) with custom timestamps
	parentMemo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This is the parent memo",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)
	require.NotNil(t, parentMemo)

	customCommentCreateTime := time.Date(2021, 6, 15, 10, 30, 0, 0, time.UTC)
	comment, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(parentMemo.Name),
			Content:    "This is a comment with custom create time",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(customCommentCreateTime),
		},
	})
	require.NoError(t, err)
	require.NotNil(t, comment)
	require.Equal(t, customCommentCreateTime.Unix(), comment.CreateTime.AsTime().Unix(), "comment create_time should match the custom timestamp")

	// Test 5: Verify that memos without custom timestamps still get auto-generated ones
	memoWithoutTimestamps, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "This memo has auto-generated timestamps",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)
	require.NotNil(t, memoWithoutTimestamps)
	require.NotNil(t, memoWithoutTimestamps.CreateTime, "create_time should be auto-generated")
	require.NotNil(t, memoWithoutTimestamps.UpdateTime, "update_time should be auto-generated")
	require.True(t, time.Now().Unix()-memoWithoutTimestamps.CreateTime.AsTime().Unix() < 5, "create_time should be recent (within 5 seconds)")
}
