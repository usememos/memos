package test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/lithammer/shortuuid/v4"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/usememos/memos/core/memoexport"
	"github.com/usememos/memos/internal/ratelimit"
	"github.com/usememos/memos/internal/testutil/fakes3"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/store"
)

// archiveFixture is the state one user builds before exporting.
type archiveFixture struct {
	user        *store.User
	userCtx     context.Context
	photo       []byte
	parent      *apipb.Memo
	archived    *apipb.Memo
	allMemoUIDs []string
}

func buildArchiveFixture(t *testing.T, ts *TestService, username string) *archiveFixture {
	t.Helper()
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, username)
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	space, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "team-notes", Title: "Team Notes"}, user.ID)
	require.NoError(t, err)

	photo := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4}
	attachment, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
		AttachmentId: "photo0001",
		Attachment:   &apipb.Attachment{Filename: "white board.png", Type: "image/png", Content: photo},
	})
	require.NoError(t, err)

	referenced, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		MemoId: "referenced1",
		Memo: &apipb.Memo{
			Content:    "Referenced memo #work",
			Visibility: apipb.Visibility_PUBLIC,
			CreateTime: timestamppb.New(mustTime(t, "2026-03-01T09:00:00Z")),
			UpdateTime: timestamppb.New(mustTime(t, "2026-03-01T09:30:00Z")),
		},
	})
	require.NoError(t, err)

	parent, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		MemoId: "parent00001",
		Memo: &apipb.Memo{
			Content:     "# Whiteboard\n\nSee the photo. No trailing newline",
			Visibility:  apipb.Visibility_PRIVATE,
			Pinned:      true,
			CreateTime:  timestamppb.New(mustTime(t, "2026-03-02T14:05:11Z")),
			UpdateTime:  timestamppb.New(mustTime(t, "2026-03-02T14:20:47Z")),
			Location:    &apipb.Location{Placeholder: "Office", Latitude: 52.52, Longitude: 13.405},
			Attachments: []*apipb.Attachment{{Name: attachment.Name}},
			Relations:   []*apipb.MemoRelation{{Type: apipb.MemoRelation_REFERENCE, RelatedMemo: &apipb.MemoRelation_MemoRef{Name: referenced.Name}}},
		},
	})
	require.NoError(t, err)
	// Creation ignores pinned; pin the memo the way the client does.
	parent, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: parent.Name, Pinned: true, UpdateTime: timestamppb.New(mustTime(t, "2026-03-02T14:20:47Z"))},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"pinned", "update_time"}},
	})
	require.NoError(t, err)

	_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Parent:     new(parent.Name),
			Content:    "A comment",
			Visibility: apipb.Visibility_PRIVATE,
			CreateTime: timestamppb.New(mustTime(t, "2026-02-28T08:00:00Z")),
		},
		MemoId: "comment0001",
	})
	require.NoError(t, err)

	spaceName := "spaces/" + space.UID
	_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		MemoId: "spacememo01",
		Memo:   &apipb.Memo{Content: "Shared with the team", Visibility: apipb.Visibility_SPACE, Space: &spaceName},
	})
	require.NoError(t, err)

	archived, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		MemoId: "archived001",
		Memo:   &apipb.Memo{Content: "Old note", Visibility: apipb.Visibility_PROTECTED},
	})
	require.NoError(t, err)
	archived, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: archived.Name, State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.NoError(t, err)

	return &archiveFixture{
		user: user, userCtx: userCtx, photo: photo, parent: parent, archived: archived,
		allMemoUIDs: []string{"referenced1", "parent00001", "comment0001", "spacememo01", "archived001"},
	}
}

func mustTime(t *testing.T, value string) time.Time {
	t.Helper()
	parsed, err := time.Parse(time.RFC3339, value)
	require.NoError(t, err)
	return parsed
}

func readArchive(t *testing.T, data []byte) *memoexport.File {
	t.Helper()
	archive, err := memoexport.Read(bytes.NewReader(data), int64(len(data)))
	require.NoError(t, err)
	return archive
}

func exportArchive(t *testing.T, ts *TestService, user *store.User) *memoexport.File {
	t.Helper()
	return readArchive(t, exportArchiveBytes(t, ts, user))
}

func exportArchiveBytes(t *testing.T, ts *TestService, user *store.User) []byte {
	t.Helper()
	var buffer bytes.Buffer
	require.NoError(t, ts.Service.WriteMemoExport(context.Background(), user, &buffer, time.Now()))
	return buffer.Bytes()
}

func archiveMemosByUID(archive *memoexport.File) map[string]*memoexport.Memo {
	byUID := make(map[string]*memoexport.Memo, len(archive.Memos))
	for _, memo := range archive.Memos {
		byUID[memo.UID] = memo
	}
	return byUID
}

func TestWriteMemoExport(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "exporter")

	// Another user's memo must never appear, even when it comments on ours.
	other, err := ts.CreateRegularUser(context.Background(), "someone-else")
	require.NoError(t, err)
	_, err = ts.Service.CreateMemo(ts.CreateUserContext(context.Background(), other.ID), &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "not yours", Visibility: apipb.Visibility_PUBLIC},
	})
	require.NoError(t, err)

	archive := exportArchive(t, ts, fixture.user)
	require.Equal(t, memoexport.ScopeKindUser, archive.Manifest.Scope.Kind)
	require.Equal(t, "exporter", archive.Manifest.Scope.User.Username)
	require.Equal(t, &memoexport.Counts{Memos: 5, Attachments: 1}, archive.Manifest.Counts)
	require.Empty(t, archive.Warnings)
	require.Len(t, archive.Memos, 5)

	byUID := archiveMemosByUID(archive)
	for _, uid := range fixture.allMemoUIDs {
		require.Contains(t, byUID, uid)
		require.Equal(t, "exporter", byUID[uid].Creator)
	}

	parent := byUID["parent00001"]
	require.Equal(t, "2026-03-02T14:05:11Z", parent.CreateTime)
	require.Equal(t, "2026-03-02T14:20:47Z", parent.UpdateTime)
	require.Equal(t, "NORMAL", parent.State)
	require.Equal(t, "PRIVATE", parent.Visibility)
	require.True(t, parent.Pinned)
	require.Equal(t, &memoexport.Location{Placeholder: "Office", Latitude: 52.52, Longitude: 13.405}, parent.Location)
	require.Equal(t, []memoexport.Relation{{Type: "REFERENCE", Memo: "referenced1"}}, parent.Relations)
	require.Empty(t, parent.Parent)
	content, err := archive.Content(parent)
	require.NoError(t, err)
	require.Equal(t, "# Whiteboard\n\nSee the photo. No trailing newline", string(content))
	require.Len(t, parent.Attachments, 1)
	entry := parent.Attachments[0]
	require.Equal(t, "photo0001", entry.UID)
	require.Equal(t, "white board.png", entry.Filename)
	require.Equal(t, "image/png", entry.Type)
	require.Equal(t, "attachments/photo0001/white board.png", entry.Path)
	digest := sha256.Sum256(fixture.photo)
	require.Equal(t, hex.EncodeToString(digest[:]), entry.SHA256)
	require.Equal(t, int64(len(fixture.photo)), entry.Size)
	photoBytes, err := archive.ReadAttachment(&entry)
	require.NoError(t, err)
	require.Equal(t, fixture.photo, photoBytes)

	comment := byUID["comment0001"]
	require.Equal(t, "parent00001", comment.Parent)
	require.Equal(t, "2026-02-28T08:00:00Z", comment.CreateTime)
	// The comment is older than its parent but must still follow it.
	require.Less(t, indexOfMemo(archive, "parent00001"), indexOfMemo(archive, "comment0001"))

	require.Equal(t, &memoexport.Space{UID: "team-notes", Title: "Team Notes"}, byUID["spacememo01"].Space)
	require.Equal(t, "SPACE", byUID["spacememo01"].Visibility)
	require.Equal(t, "ARCHIVED", byUID["archived001"].State)
	require.Equal(t, "PROTECTED", byUID["archived001"].Visibility)
	require.Equal(t, []string{"work"}, byUID["referenced1"].Tags)
}

func TestWriteMemoExportSkipsEmptyStoredReaction(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	author, err := ts.CreateRegularUser(ctx, "memo-author")
	require.NoError(t, err)
	peer, err := ts.CreateRegularUser(ctx, "reactor")
	require.NoError(t, err)
	memo, err := ts.Store.CreateMemo(ctx, &store.Memo{
		UID: "legacy-reactions", CreatorID: author.ID, Content: "public memo", Visibility: store.Public,
	})
	require.NoError(t, err)

	// Earlier versions accepted an empty reaction type through the API.
	for _, reactionType := range []string{"", "👍"} {
		_, err := ts.Store.UpsertReaction(ctx, &store.Reaction{
			MemoID: memo.ID, CreatorID: peer.ID, ReactionType: reactionType,
		})
		require.NoError(t, err)
	}

	archive := exportArchive(t, ts, author)
	require.Len(t, archive.Memos, 1)
	require.Len(t, archive.Memos[0].Reactions, 1)
	require.Equal(t, "👍", archive.Memos[0].Reactions[0].ReactionType)
	require.Equal(t, peer.Username, archive.Memos[0].Reactions[0].Creator)
}

func TestWriteMemoExportWithWildcardAttachmentType(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "legacy-exporter")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	content := []byte("attachment bytes")
	attachment, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
		AttachmentId: "legacyphoto1",
		Attachment:   &apipb.Attachment{Filename: "legacy.bin", Type: "image/*", Content: content},
	})
	require.NoError(t, err)
	require.Equal(t, "image/*", attachment.Type)
	_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "A memo with an old attachment", Attachments: []*apipb.Attachment{{Name: attachment.Name}}},
	})
	require.NoError(t, err)

	archive := exportArchive(t, ts, user)
	require.Len(t, archive.Memos, 1)
	require.Len(t, archive.Memos[0].Attachments, 1)
	entry := archive.Memos[0].Attachments[0]
	require.Equal(t, "application/octet-stream", entry.Type)
	got, err := archive.ReadAttachment(&entry)
	require.NoError(t, err)
	require.Equal(t, content, got)
}

// TestWriteMemoExportLeavesOutMissingAttachmentContent covers an attachment
// whose content its storage no longer holds. The export goes on without it, and
// the manifest count, taken before the content was read, shows a reader the gap.
func TestWriteMemoExportLeavesOutMissingAttachmentContent(t *testing.T) {
	kept := []byte("kept bytes")
	// build creates a memo with two attachments and returns the stored row of the one to lose.
	build := func(t *testing.T, ts *TestService, username string) (*store.User, *store.Attachment) {
		t.Helper()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, username)
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)
		names := []*apipb.Attachment{}
		for uid, content := range map[string][]byte{"keptfile0001": kept, "lostfile0001": []byte("lost bytes")} {
			attachment, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
				AttachmentId: uid,
				Attachment:   &apipb.Attachment{Filename: uid + ".txt", Type: "text/plain", Content: content},
			})
			require.NoError(t, err)
			names = append(names, &apipb.Attachment{Name: attachment.Name})
		}
		_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
			MemoId: "twofiles001",
			Memo:   &apipb.Memo{Content: "Two files", Attachments: names},
		})
		require.NoError(t, err)
		lostUID := "lostfile0001"
		lost, err := ts.Store.GetAttachment(ctx, &store.FindAttachment{UID: &lostUID})
		require.NoError(t, err)
		require.NotNil(t, lost)
		return user, lost
	}
	requireGap := func(t *testing.T, ts *TestService, user *store.User) {
		t.Helper()
		archive := exportArchive(t, ts, user)
		require.Equal(t, &memoexport.Counts{Memos: 1, Attachments: 2}, archive.Manifest.Counts)
		require.Len(t, archive.Memos, 1)
		require.Len(t, archive.Memos[0].Attachments, 1)
		entry := archive.Memos[0].Attachments[0]
		require.Equal(t, "keptfile0001", entry.UID)
		got, err := archive.ReadAttachment(&entry)
		require.NoError(t, err)
		require.Equal(t, kept, got)
		require.Len(t, archive.Warnings, 1)
		require.Equal(t, "manifest counts 2 attachments but the archive holds 1", archive.Warnings[0].Message)
	}

	t.Run("local file", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		user, lost := build(t, ts, "lost-local")
		require.Equal(t, storepb.AttachmentStorageType_LOCAL, lost.StorageType)
		path := filepath.Join(ts.Profile.Data, filepath.FromSlash(lost.Reference))
		require.NoError(t, os.Remove(path))

		requireGap(t, ts, user)

		// Content that is there but cannot be read is not a gap: the export fails.
		require.NoError(t, os.Mkdir(path, 0o755))
		var buffer bytes.Buffer
		err := ts.Service.WriteMemoExport(context.Background(), user, &buffer, time.Now())
		require.Error(t, err)
	})

	t.Run("S3 object", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		fake := fakes3.New(t, "lost-export")
		storage := fakeStorage("lost-s3", "Lost", fake.Config("lost-export"))
		upsertS3StorageSetting(context.Background(), t, ts, storage.Id, storage)
		user, lost := build(t, ts, "lost-s3")
		require.Equal(t, storepb.AttachmentStorageType_S3, lost.StorageType)
		require.NoError(t, fake.DeleteObject("lost-export", lost.Payload.GetS3Object().GetKey()))

		requireGap(t, ts, user)
	})
}

func TestWriteMemoExportCrossChunkRelations(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()

	user, err := ts.CreateRegularUser(ctx, "chunked-exporter")
	require.NoError(t, err)
	other, err := ts.CreateRegularUser(ctx, "other-user")
	require.NoError(t, err)

	const totalMemos = 501
	baseTimeSec := mustTime(t, "2026-03-01T00:00:00Z").Unix()
	memos := make([]*store.Memo, 0, totalMemos)
	for i := range totalMemos {
		tsSec := baseTimeSec + int64(i)
		memo, err := ts.Store.CreateMemo(ctx, &store.Memo{
			UID:        "chunk-memo-" + strconv.Itoa(i),
			CreatorID:  user.ID,
			CreatedTs:  tsSec,
			UpdatedTs:  tsSec,
			RowStatus:  store.Normal,
			Content:    "memo " + strconv.Itoa(i),
			Visibility: store.Public,
		})
		require.NoError(t, err)
		memos = append(memos, memo)
	}
	otherMemo, err := ts.Store.CreateMemo(ctx, &store.Memo{
		UID:        "other-user-memo",
		CreatorID:  other.ID,
		CreatedTs:  baseTimeSec,
		UpdatedTs:  baseTimeSec,
		RowStatus:  store.Normal,
		Content:    "other memo",
		Visibility: store.Public,
	})
	require.NoError(t, err)

	first, last := memos[0], memos[len(memos)-1]
	for _, rel := range []*store.MemoRelation{
		{MemoID: first.ID, RelatedMemoID: last.ID, Type: store.MemoRelationReference},
		{MemoID: last.ID, RelatedMemoID: first.ID, Type: store.MemoRelationReference},
		{MemoID: first.ID, RelatedMemoID: otherMemo.ID, Type: store.MemoRelationReference},
		{MemoID: otherMemo.ID, RelatedMemoID: last.ID, Type: store.MemoRelationReference},
	} {
		_, err := ts.Store.UpsertMemoRelation(ctx, rel)
		require.NoError(t, err)
	}

	archive := exportArchive(t, ts, user)
	require.Len(t, archive.Memos, totalMemos)

	byUID := archiveMemosByUID(archive)
	require.ElementsMatch(t, []memoexport.Relation{
		{Type: memoexport.RelationReference, Memo: last.UID},
		{Type: memoexport.RelationReference, Memo: otherMemo.UID},
	}, byUID[first.UID].Relations)
	require.Equal(t, []memoexport.Relation{
		{Type: memoexport.RelationReference, Memo: first.UID},
	}, byUID[last.UID].Relations)
}

func indexOfMemo(archive *memoexport.File, uid string) int {
	for index, memo := range archive.Memos {
		if memo.UID == uid {
			return index
		}
	}
	return -1
}

func TestImportMemoExportIntoAnotherAccount(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "exporter")
	archive := exportArchive(t, ts, fixture.user)

	ctx := context.Background()
	importer, err := ts.CreateRegularUser(ctx, "importer")
	require.NoError(t, err)
	importerCtx := ts.CreateUserContext(ctx, importer.ID)

	report, err := ts.Service.ImportMemoExport(importerCtx, importer, archive, apipb.ImportMemosRequest_SKIP)
	require.NoError(t, err)
	require.Equal(t, int32(5), report.Created)
	require.Zero(t, report.Updated)
	require.Zero(t, report.Skipped)
	require.Zero(t, report.Failed, "%v", report.Failures)
	// The space memo cannot land in a space the importer does not belong to.
	require.Len(t, report.Warnings, 2)
	require.Contains(t, report.Warnings[0].Message, "space")
	require.Contains(t, report.Warnings[1].Message, "SPACE visibility")

	memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &importer.ID})
	require.NoError(t, err)
	require.Len(t, memos, 5)
	byContent := make(map[string]*store.Memo, len(memos))
	for _, memo := range memos {
		byContent[memo.Content] = memo
		// The exporter still owns every original UID, so each import got a fresh one.
		require.NotContains(t, fixture.allMemoUIDs, memo.UID)
		require.Equal(t, importer.ID, memo.CreatorID)
	}

	parent := byContent["# Whiteboard\n\nSee the photo. No trailing newline"]
	require.NotNil(t, parent)
	require.True(t, parent.Pinned)
	require.Equal(t, store.Private, parent.Visibility)
	require.Equal(t, mustTime(t, "2026-03-02T14:05:11Z").Unix(), parent.CreatedTs)
	require.Equal(t, mustTime(t, "2026-03-02T14:20:47Z").Unix(), parent.UpdatedTs)
	require.Equal(t, "Office", parent.Payload.GetLocation().GetPlaceholder())
	require.InDelta(t, 52.52, parent.Payload.GetLocation().GetLatitude(), 0.0001)

	comment := byContent["A comment"]
	require.NotNil(t, comment)
	require.NotNil(t, comment.ParentUID)
	require.Equal(t, parent.UID, *comment.ParentUID)

	referenced := byContent["Referenced memo #work"]
	require.NotNil(t, referenced)
	require.Equal(t, []string{"work"}, referenced.Payload.GetTags())
	relations, err := ts.Store.ListMemoRelations(ctx, &store.FindMemoRelation{MemoID: &parent.ID})
	require.NoError(t, err)
	var references []*store.MemoRelation
	for _, relation := range relations {
		if relation.Type == store.MemoRelationReference {
			references = append(references, relation)
		}
	}
	require.Len(t, references, 1)
	require.Equal(t, referenced.ID, references[0].RelatedMemoID)

	spaceMemo := byContent["Shared with the team"]
	require.NotNil(t, spaceMemo)
	require.Nil(t, spaceMemo.SpaceID)
	require.Equal(t, store.Private, spaceMemo.Visibility)

	archived := byContent["Old note"]
	require.NotNil(t, archived)
	require.Equal(t, store.Archived, archived.RowStatus)
	require.Equal(t, store.Protected, archived.Visibility)

	attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &parent.ID})
	require.NoError(t, err)
	require.Len(t, attachments, 1)
	require.Equal(t, "white board.png", attachments[0].Filename)
	require.Equal(t, importer.ID, attachments[0].CreatorID)
	require.NotEqual(t, "photo0001", attachments[0].UID, "the exporter still owns the original attachment UID")
	blob, err := ts.Service.GetAttachmentBlob(ctx, attachments[0])
	require.NoError(t, err)
	require.Equal(t, fixture.photo, blob)
}

func TestImportMemoExportCommentUnderArchivedParent(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	owner, err := ts.CreateRegularUser(ctx, "archivist")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	create := func(id, content, parent string) *apipb.Memo {
		memo := &apipb.Memo{Content: content, Visibility: apipb.Visibility_PRIVATE}
		if parent != "" {
			memo.Parent = new(parent)
		}
		created, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{MemoId: id, Memo: memo})
		require.NoError(t, err)
		return created
	}
	parent := create("archparent01", "Archived parent", "")
	comment := create("archcomment1", "Comment under archived parent", parent.Name)
	create("archreply01", "Reply under the comment", comment.Name)

	archivedAt := mustTime(t, "2026-03-02T12:00:00Z")
	archiveMemo := func(name string) {
		_, err := ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: name, State: apipb.State_ARCHIVED, UpdateTime: timestamppb.New(archivedAt)},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state", "update_time"}},
		})
		require.NoError(t, err)
	}
	archiveMemo(parent.Name)
	archive := exportArchive(t, ts, owner)

	importer, err := ts.CreateRegularUser(ctx, "receiver")
	require.NoError(t, err)
	report, err := ts.Service.ImportMemoExport(ts.CreateUserContext(ctx, importer.ID), importer, archive, apipb.ImportMemosRequest_SKIP)
	require.NoError(t, err)
	require.Zero(t, report.Failed, "%v", report.Failures)
	require.Equal(t, int32(3), report.Created)

	memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &importer.ID})
	require.NoError(t, err)
	byContent := map[string]*store.Memo{}
	for _, memo := range memos {
		byContent[memo.Content] = memo
	}
	importedParent, importedComment, importedReply := byContent["Archived parent"], byContent["Comment under archived parent"], byContent["Reply under the comment"]
	require.NotNil(t, importedParent)
	require.Equal(t, store.Archived, importedParent.RowStatus)
	require.Equal(t, archivedAt.Unix(), importedParent.UpdatedTs)
	require.NotNil(t, importedComment)
	require.NotNil(t, importedComment.ParentUID)
	require.Equal(t, importedParent.UID, *importedComment.ParentUID)
	require.NotNil(t, importedReply)
	require.NotNil(t, importedReply.ParentUID)
	require.Equal(t, importedComment.UID, *importedReply.ParentUID)
}

func TestImportMemoExportCommentUnderAlreadyArchivedParent(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	owner, err := ts.CreateRegularUser(ctx, "archivist-existing")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)

	parent, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		MemoId: "archparent02",
		Memo:   &apipb.Memo{Content: "Archived parent", Visibility: apipb.Visibility_PRIVATE},
	})
	require.NoError(t, err)
	comment, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		MemoId: "archcomment2",
		Memo:   &apipb.Memo{Parent: new(parent.Name), Content: "Missing comment", Visibility: apipb.Visibility_PRIVATE},
	})
	require.NoError(t, err)
	archivedAt := mustTime(t, "2026-03-02T12:00:00Z")
	_, err = ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: parent.Name, State: apipb.State_ARCHIVED, UpdateTime: timestamppb.New(archivedAt)},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state", "update_time"}},
	})
	require.NoError(t, err)
	archive := exportArchive(t, ts, owner)

	for _, tc := range []struct {
		policy                    apipb.ImportMemosRequest_ConflictPolicy
		created, updated, skipped int32
	}{
		{apipb.ImportMemosRequest_REPLACE, 1, 1, 0},
		{apipb.ImportMemosRequest_SKIP, 1, 0, 1},
	} {
		_, err = ts.Service.DeleteMemo(ownerCtx, &apipb.DeleteMemoRequest{Name: comment.Name})
		require.NoError(t, err)
		report, err := ts.Service.ImportMemoExport(ownerCtx, owner, archive, tc.policy)
		require.NoError(t, err)
		require.Zero(t, report.Failed, "%v", report.Failures)
		require.Equal(t, tc.created, report.Created)
		require.Equal(t, tc.updated, report.Updated)
		require.Equal(t, tc.skipped, report.Skipped)

		parentUID := "archparent02"
		storedParent, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &parentUID})
		require.NoError(t, err)
		require.Equal(t, store.Archived, storedParent.RowStatus)
		require.Equal(t, archivedAt.Unix(), storedParent.UpdatedTs)
		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &owner.ID})
		require.NoError(t, err)
		var storedComment *store.Memo
		for _, memo := range memos {
			if memo.Content == "Missing comment" {
				storedComment = memo
			}
		}
		require.NotNil(t, storedComment)
		require.NotNil(t, storedComment.ParentUID)
		require.Equal(t, storedParent.UID, *storedComment.ParentUID)
	}
}

func TestImportMemoExportIntoAnotherAccountTwice(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "exporter")
	data := exportArchiveBytes(t, ts, fixture.user)
	openArchive := func() *memoexport.File { return readArchive(t, data) }

	ctx := context.Background()
	importer, err := ts.CreateRegularUser(ctx, "importer")
	require.NoError(t, err)
	importerCtx := ts.CreateUserContext(ctx, importer.ID)
	ownMemos := func() map[string]*store.Memo {
		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &importer.ID})
		require.NoError(t, err)
		byContent := make(map[string]*store.Memo, len(memos))
		for _, memo := range memos {
			byContent[memo.Content] = memo
		}
		require.Len(t, byContent, len(memos), "no memo was imported twice")
		return byContent
	}

	report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_SKIP)
	require.NoError(t, err)
	require.Equal(t, int32(5), report.Created, "%v", report.Failures)
	first := ownMemos()
	require.Len(t, first, 5)

	t.Run("plan counts earlier imports as existing", func(t *testing.T) {
		plan, err := ts.Service.PlanMemoImport(importerCtx, importer, openArchive())
		require.NoError(t, err)
		require.Equal(t, int32(5), plan.Existing)
		require.Zero(t, plan.Renamed)
		require.Zero(t, plan.New)
	})

	t.Run("skip is idempotent", func(t *testing.T) {
		report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Skipped)
		require.Zero(t, report.Created+report.Updated+report.Failed, "%v", report.Failures)
		require.Len(t, ownMemos(), 5)
	})

	t.Run("replace updates the earlier import", func(t *testing.T) {
		parent := first["# Whiteboard\n\nSee the photo. No trailing newline"]
		_, err := ts.Service.UpdateMemo(importerCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: "memos/" + parent.UID, Content: "edited after import"},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
		})
		require.NoError(t, err)

		report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Updated, "%v", report.Failures)
		require.Zero(t, report.Created+report.Failed)
		for _, warning := range report.Warnings {
			require.NotContains(t, warning.Message, "comment threading")
		}

		memos := ownMemos()
		require.Len(t, memos, 5)
		restored := memos["# Whiteboard\n\nSee the photo. No trailing newline"]
		require.NotNil(t, restored)
		require.Equal(t, parent.ID, restored.ID)
		comment := memos["A comment"]
		require.NotNil(t, comment.ParentUID)
		require.Equal(t, parent.UID, *comment.ParentUID)
		relations, err := ts.Store.ListMemoRelations(ctx, &store.FindMemoRelation{MemoID: &parent.ID, Type: new(store.MemoRelationReference)})
		require.NoError(t, err)
		require.Len(t, relations, 1)
		require.Equal(t, memos["Referenced memo #work"].ID, relations[0].RelatedMemoID)
		attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &parent.ID})
		require.NoError(t, err)
		require.Len(t, attachments, 1, "the bound attachment is kept, not duplicated")
	})

	t.Run("duplicate creates copies", func(t *testing.T) {
		report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_DUPLICATE)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Created, "%v", report.Failures)
		require.Zero(t, report.Failed)
		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &importer.ID})
		require.NoError(t, err)
		require.Len(t, memos, 10)
		// Undo the copies so later subtests see one import.
		for _, memo := range memos {
			if first[memo.Content] == nil || first[memo.Content].ID != memo.ID {
				require.NoError(t, ts.Store.DeleteMemo(ctx, &store.DeleteMemo{ID: memo.ID}))
			}
		}
		require.Len(t, ownMemos(), 5)
	})

	t.Run("earlier import is found after the source memo is deleted", func(t *testing.T) {
		uid := "referenced1"
		source, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
		require.NoError(t, err)
		require.NoError(t, ts.Store.DeleteMemo(ctx, &store.DeleteMemo{ID: source.ID}))

		report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Skipped)
		require.Zero(t, report.Created+report.Failed, "%v", report.Failures)
		require.Len(t, ownMemos(), 5)
	})

	t.Run("uid taken by a third account gets a fresh one", func(t *testing.T) {
		// Free one imported memo's UID and let another account take it.
		taken := first["Old note"]
		require.NoError(t, ts.Store.DeleteMemo(ctx, &store.DeleteMemo{ID: taken.ID}))
		stranger, err := ts.CreateRegularUser(ctx, "stranger")
		require.NoError(t, err)
		_, err = ts.Service.CreateMemo(ts.CreateUserContext(ctx, stranger.ID), &apipb.CreateMemoRequest{
			MemoId: taken.UID, Memo: &apipb.Memo{Content: "took the uid", Visibility: apipb.Visibility_PRIVATE},
		})
		require.NoError(t, err)

		plan, err := ts.Service.PlanMemoImport(importerCtx, importer, openArchive())
		require.NoError(t, err)
		require.Equal(t, int32(4), plan.Existing)
		require.Equal(t, int32(1), plan.Renamed)

		report, err := ts.Service.ImportMemoExport(importerCtx, importer, openArchive(), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(4), report.Skipped)
		require.Equal(t, int32(1), report.Created, "%v", report.Failures)
		memos := ownMemos()
		require.Len(t, memos, 5)
		require.NotEqual(t, taken.UID, memos["Old note"].UID)
	})
}

func TestImportMemoExportIntoAnotherAccountKeepsReferenceToFailedRecord(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "exporter")
	data := exportArchiveBytes(t, ts, fixture.user)

	ctx := context.Background()
	importer, err := ts.CreateRegularUser(ctx, "importer")
	require.NoError(t, err)
	importerCtx := ts.CreateUserContext(ctx, importer.ID)
	report, err := ts.Service.ImportMemoExport(importerCtx, importer, readArchive(t, data), apipb.ImportMemosRequest_SKIP)
	require.NoError(t, err)
	require.Equal(t, int32(5), report.Created, "%v", report.Failures)
	memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &importer.ID})
	require.NoError(t, err)
	byContent := make(map[string]*store.Memo, len(memos))
	for _, memo := range memos {
		byContent[memo.Content] = memo
	}
	parent := byContent["# Whiteboard\n\nSee the photo. No trailing newline"]
	referenced := byContent["Referenced memo #work"]

	// The referenced memo now fails validation; the memo referencing it must
	// keep pointing at the importer's copy, not the exporter's public memo.
	archive := readArchive(t, data)
	archiveMemosByUID(archive)["referenced1"].CreateTime = "not a time"
	report, err = ts.Service.ImportMemoExport(importerCtx, importer, archive, apipb.ImportMemosRequest_REPLACE)
	require.NoError(t, err)
	require.Equal(t, int32(1), report.Failed)
	require.Equal(t, int32(4), report.Updated, "%v", report.Failures)
	relations, err := ts.Store.ListMemoRelations(ctx, &store.FindMemoRelation{MemoID: &parent.ID, Type: new(store.MemoRelationReference)})
	require.NoError(t, err)
	require.Len(t, relations, 1)
	require.Equal(t, referenced.ID, relations[0].RelatedMemoID)
}

func TestPlanMemoImport(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "owner")
	archive := exportArchive(t, ts, fixture.user)
	ctx := context.Background()

	// Delete one memo so its UID is free, and let another account take one.
	_, err := ts.Service.DeleteMemo(fixture.userCtx, &apipb.DeleteMemoRequest{Name: fixture.archived.Name})
	require.NoError(t, err)
	other, err := ts.CreateRegularUser(ctx, "other")
	require.NoError(t, err)
	otherCtx := ts.CreateUserContext(ctx, other.ID)
	stranger, err := ts.CreateRegularUser(ctx, "stranger")
	require.NoError(t, err)
	_, err = ts.Service.CreateMemo(ts.CreateUserContext(ctx, stranger.ID), &apipb.CreateMemoRequest{
		MemoId: "archived001", Memo: &apipb.Memo{Content: "took the uid", Visibility: apipb.Visibility_PRIVATE},
	})
	require.NoError(t, err)

	plan, err := ts.Service.PlanMemoImport(fixture.userCtx, fixture.user, archive)
	require.NoError(t, err)
	require.Equal(t, int32(5), plan.MemoCount)
	require.Equal(t, int32(4), plan.Existing)
	require.Equal(t, int32(1), plan.Renamed)
	require.Zero(t, plan.New)

	plan, err = ts.Service.PlanMemoImport(otherCtx, other, archive)
	require.NoError(t, err)
	require.Zero(t, plan.Existing)
	require.Equal(t, int32(5), plan.Renamed)
	require.Zero(t, plan.New)
}

func TestImportMemoExportConflictPolicies(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	fixture := buildArchiveFixture(t, ts, "owner")
	data := exportArchiveBytes(t, ts, fixture.user)
	ctx := context.Background()
	openArchive := func() *memoexport.File { return readArchive(t, data) }
	countOwn := func() int {
		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &fixture.user.ID})
		require.NoError(t, err)
		return len(memos)
	}

	t.Run("skip is idempotent", func(t *testing.T) {
		report, err := ts.Service.ImportMemoExport(fixture.userCtx, fixture.user, openArchive(), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Skipped)
		require.Zero(t, report.Created+report.Updated+report.Failed)
		require.Equal(t, 5, countOwn())
	})

	t.Run("replace updates in place", func(t *testing.T) {
		// Change the memo on the instance, then bring the archive back.
		_, err := ts.Service.UpdateMemo(fixture.userCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: fixture.parent.Name, Content: "edited after export", Pinned: false},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content", "pinned"}},
		})
		require.NoError(t, err)

		report, err := ts.Service.ImportMemoExport(fixture.userCtx, fixture.user, openArchive(), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Updated, "%v", report.Failures)
		require.Zero(t, report.Failed)
		require.Equal(t, 5, countOwn())

		uid := "parent00001"
		restored, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
		require.NoError(t, err)
		require.Equal(t, "# Whiteboard\n\nSee the photo. No trailing newline", restored.Content)
		require.True(t, restored.Pinned)
		require.Equal(t, mustTime(t, "2026-03-02T14:20:47Z").Unix(), restored.UpdatedTs)
		attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &restored.ID})
		require.NoError(t, err)
		require.Len(t, attachments, 1, "the bound attachment is kept, not duplicated")
		require.Equal(t, "photo0001", attachments[0].UID)
	})

	t.Run("replace restores references", func(t *testing.T) {
		references := func(name string) []string {
			memo, err := ts.Service.GetMemo(fixture.userCtx, &apipb.GetMemoRequest{Name: name})
			require.NoError(t, err)
			var related []string
			for _, relation := range memo.Relations {
				if relation.Memo.Name == name {
					related = append(related, relation.RelatedMemo.Name)
				}
			}
			return related
		}
		// Neither reference is in the archive: it has none for the first memo
		// and another one for the second.
		for _, name := range []string{fixture.archived.Name, fixture.parent.Name} {
			_, err := ts.Service.SetMemoRelations(fixture.userCtx, &apipb.SetMemoRelationsRequest{
				Name: name,
				Relations: []*apipb.MemoRelation{{
					Type:        apipb.MemoRelation_REFERENCE,
					RelatedMemo: &apipb.MemoRelation_MemoRef{Name: "memos/spacememo01"},
				}},
			})
			require.NoError(t, err)
			require.Equal(t, []string{"memos/spacememo01"}, references(name))
		}

		report, err := ts.Service.ImportMemoExport(fixture.userCtx, fixture.user, openArchive(), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Updated, "%v", report.Failures)
		require.Empty(t, report.Warnings)
		require.Equal(t, []string{"memos/referenced1"}, references(fixture.parent.Name))
		require.Empty(t, references(fixture.archived.Name))
	})

	t.Run("duplicate creates copies", func(t *testing.T) {
		report, err := ts.Service.ImportMemoExport(fixture.userCtx, fixture.user, openArchive(), apipb.ImportMemosRequest_DUPLICATE)
		require.NoError(t, err)
		require.Equal(t, int32(5), report.Created, "%v", report.Failures)
		require.Zero(t, report.Failed)
		require.Equal(t, 10, countOwn())

		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &fixture.user.ID})
		require.NoError(t, err)
		var copies []*store.Memo
		for _, memo := range memos {
			if memo.Content == "A comment" && memo.UID != "comment0001" {
				copies = append(copies, memo)
			}
		}
		require.Len(t, copies, 1)
		require.NotNil(t, copies[0].ParentUID)
		require.NotEqual(t, "parent00001", *copies[0].ParentUID, "the copied comment threads under the copied parent")
	})
}

func userName(user *store.User) string {
	return api.BuildUserName(user.Username)
}

func TestImportMemosExportFormats(t *testing.T) {
	for _, filename := range []string{"golden.zip", "legacy.zip"} {
		t.Run(filename, func(t *testing.T) {
			ts := NewTestService(t)
			defer ts.Cleanup()
			t.Cleanup(ts.Service.CloseUploads)
			user, err := ts.CreateRegularUser(context.Background(), "importer")
			require.NoError(t, err)
			ctx := ts.CreateUserContext(context.Background(), user.ID)
			data, err := os.ReadFile(filepath.Join("..", "..", "..", "core", "memoexport", "testdata", "1.0", filename))
			require.NoError(t, err)
			response, err := ts.Service.ImportMemos(ctx, &apipb.ImportMemosRequest{
				Name:        userName(user),
				Upload:      &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(data))}},
				Data:        data,
				FinishWrite: true,
			})
			require.NoError(t, err)
			report := response.GetReport()
			require.NotNil(t, report)
			require.EqualValues(t, 3, report.Created)
			require.Empty(t, report.Failures)
			memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &user.ID})
			require.NoError(t, err)
			require.Len(t, memos, 3)
			archived := 0
			for _, memo := range memos {
				if memo.RowStatus == store.Archived {
					archived++
				}
			}
			require.Equal(t, 1, archived)
		})
	}
}

func TestImportMemos(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	t.Cleanup(ts.Service.CloseUploads)
	fixture := buildArchiveFixture(t, ts, "owner")
	exported := exportArchiveBytes(t, ts, fixture.user)
	name := userName(fixture.user)
	importMemos := func(ctx context.Context, request *apipb.ImportMemosRequest) (*apipb.ImportMemosResponse, error) {
		request.Name = name
		return ts.Service.ImportMemos(ctx, request)
	}

	t.Run("one call stages, plans, then imports on a second finish", func(t *testing.T) {
		response, err := importMemos(fixture.userCtx, &apipb.ImportMemosRequest{
			Upload:       &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(exported))}},
			Data:         exported,
			FinishWrite:  true,
			ValidateOnly: true,
		})
		require.NoError(t, err)
		require.NotEmpty(t, response.UploadId)
		require.Equal(t, int64(len(exported)), response.CommittedSize)
		plan := response.GetPlan()
		require.NotNil(t, plan, "a validate-only finish returns the plan")
		require.Equal(t, "owner", plan.Exporter)
		require.Equal(t, int32(5), plan.MemoCount)
		require.Equal(t, int32(1), plan.AttachmentCount)
		require.Equal(t, int32(5), plan.Existing)
		require.NotNil(t, plan.ExportTime)

		response, err = importMemos(fixture.userCtx, &apipb.ImportMemosRequest{
			Upload:         &apipb.ImportMemosRequest_UploadId{UploadId: response.UploadId},
			WriteOffset:    int64(len(exported)),
			FinishWrite:    true,
			ConflictPolicy: apipb.ImportMemosRequest_SKIP,
		})
		require.NoError(t, err)
		report := response.GetReport()
		require.NotNil(t, report, "a finishing call without validate_only imports")
		require.Equal(t, int32(5), report.Skipped)

		// A later call for an imported upload returns the same report.
		again, err := importMemos(fixture.userCtx, &apipb.ImportMemosRequest{
			Upload:      &apipb.ImportMemosRequest_UploadId{UploadId: response.UploadId},
			WriteOffset: int64(len(exported)),
			FinishWrite: true,
		})
		require.NoError(t, err)
		require.Equal(t, int32(5), again.GetReport().Skipped)
	})

	t.Run("chunks arrive in order and import straight away", func(t *testing.T) {
		importer, err := ts.CreateRegularUser(context.Background(), "chunked")
		require.NoError(t, err)
		importerCtx := ts.CreateUserContext(context.Background(), importer.ID)
		half := len(exported) / 2
		first, err := ts.Service.ImportMemos(importerCtx, &apipb.ImportMemosRequest{
			Name:   userName(importer),
			Upload: &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(exported))}},
			Data:   exported[:half],
		})
		require.NoError(t, err)
		require.Nil(t, first.Result)
		require.Equal(t, int64(half), first.CommittedSize)
		second, err := ts.Service.ImportMemos(importerCtx, &apipb.ImportMemosRequest{
			Name:        userName(importer),
			Upload:      &apipb.ImportMemosRequest_UploadId{UploadId: first.UploadId},
			WriteOffset: int64(half),
			Data:        exported[half:],
			FinishWrite: true,
		})
		require.NoError(t, err)
		require.Equal(t, int32(5), second.GetReport().Created)
	})

	t.Run("rejects a file that is not an archive", func(t *testing.T) {
		garbage := []byte("not a zip")
		_, err := importMemos(fixture.userCtx, &apipb.ImportMemosRequest{
			Upload:      &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(garbage))}},
			Data:        garbage,
			FinishWrite: true,
		})
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		require.Contains(t, err.Error(), "invalid memo export file")
	})

	t.Run("refuses another account's upload id", func(t *testing.T) {
		response, err := importMemos(fixture.userCtx, &apipb.ImportMemosRequest{
			Upload: &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(exported))}},
		})
		require.NoError(t, err)
		other, err := ts.CreateRegularUser(context.Background(), "intruder")
		require.NoError(t, err)
		_, err = ts.Service.ImportMemos(ts.CreateUserContext(context.Background(), other.ID), &apipb.ImportMemosRequest{
			Name:   userName(other),
			Upload: &apipb.ImportMemosRequest_UploadId{UploadId: response.UploadId},
		})
		require.Equal(t, codes.NotFound, status.Code(err))
	})
}

// buildImportArchive writes a one-memo export file whose attachments are given
// as (uid, filename, bytes). Sizes and digests are computed from the bytes.
func buildImportArchive(t *testing.T, username string, attachments []struct {
	uid, filename string
	content       []byte
}) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := memoexport.NewWriter(&buf, mustTime(t, "2026-04-01T00:00:00Z"))
	require.NoError(t, writer.WriteManifest(&memoexport.Manifest{
		Format: memoexport.Format, FormatVersion: memoexport.FormatVersion,
		Generator:  memoexport.Generator{Name: "test", Version: "1"},
		ExportTime: "2026-04-01T00:00:00Z",
		Scope:      memoexport.Scope{Kind: memoexport.ScopeKindUser, User: &memoexport.ScopeUser{Username: username}},
	}))
	record := &memoexport.Memo{
		UID: "importedmemo1", Creator: username, CreateTime: "2026-04-01T00:00:00Z", UpdateTime: "2026-04-01T00:00:00Z",
		State: "NORMAL", Visibility: "PRIVATE", ContentPath: memoexport.ContentPath("importedmemo1"),
	}
	for _, attachment := range attachments {
		path := memoexport.AttachmentPath(attachment.uid, attachment.filename)
		digest, size, err := writer.WriteAttachment(path, bytes.NewReader(attachment.content))
		require.NoError(t, err)
		record.Attachments = append(record.Attachments, memoexport.Attachment{
			UID: attachment.uid, Filename: attachment.filename, Type: "application/octet-stream", Size: size, SHA256: digest, Path: path,
			CreateTime: "2026-04-01T00:00:00Z",
		})
	}
	require.NoError(t, writer.WriteMemo(record, []byte("imported memo")))
	require.NoError(t, writer.Close())
	return buf.Bytes()
}

// An archive entry larger than the user's per-file limit fails its memo, and
// a memo that fails to import must not take a pre-existing attachment of the
// user with it: only attachments the run stored are discarded.
func TestImportMemosFailureKeepsPreexistingAttachment(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	t.Cleanup(ts.Service.CloseUploads)
	ctx := context.Background()
	setDefaultUploadLimit(ctx, t, ts.Store, 1<<20)
	user, err := ts.CreateRegularUser(ctx, "keeper")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	existingContent := []byte("bytes the user already uploaded")
	existing, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
		AttachmentId: "keepme0001",
		Attachment:   &apipb.Attachment{Filename: "keep.bin", Type: "application/octet-stream", Content: existingContent},
	})
	require.NoError(t, err)

	archive := buildImportArchive(t, "keeper", []struct {
		uid, filename string
		content       []byte
	}{
		{"keepme0001", "keep.bin", existingContent},
		{"toolarge01", "big.bin", bytes.Repeat([]byte("x"), 2<<20)},
	})
	response, err := ts.Service.ImportMemos(userCtx, &apipb.ImportMemosRequest{
		Name:        userName(user),
		Upload:      &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(archive))}},
		Data:        archive,
		FinishWrite: true,
	})
	require.NoError(t, err)
	report := response.GetReport()
	require.NotNil(t, report)
	require.Equal(t, int32(1), report.Failed)
	require.Zero(t, report.Created)

	kept, err := ts.Service.GetAttachment(userCtx, &apipb.GetAttachmentRequest{Name: existing.Name})
	require.NoError(t, err, "the pre-existing attachment survives the failed import")
	require.Equal(t, existing.Name, kept.Name)
}

// Imported memos and stored attachments count against the same per-user
// write and upload budgets as the regular create paths.
func TestImportMemosChargesWriteAndUploadBudgets(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	t.Cleanup(ts.Service.CloseUploads)
	limiter := ratelimit.NewMemoryLimiter(ratelimit.DefaultPolicy())
	ts.Service.RateLimiter = limiter
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "charged")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	key := strconv.Itoa(int(user.ID))
	writeBefore := limiter.Allowed(ratelimit.ScopeWriteUser, key, 1).Remaining
	uploadBefore := limiter.Allowed(ratelimit.ScopeUploadUser, key, 1).Remaining

	archive := buildImportArchive(t, "charged", []struct {
		uid, filename string
		content       []byte
	}{{"newfile001", "new.bin", []byte("fresh bytes")}})
	response, err := ts.Service.ImportMemos(userCtx, &apipb.ImportMemosRequest{
		Name:        userName(user),
		Upload:      &apipb.ImportMemosRequest_Spec{Spec: &apipb.ImportMemosSpec{TotalSize: int64(len(archive))}},
		Data:        archive,
		FinishWrite: true,
	})
	require.NoError(t, err)
	require.Equal(t, int32(1), response.GetReport().Created)

	require.Equal(t, writeBefore-1, limiter.Allowed(ratelimit.ScopeWriteUser, key, 1).Remaining)
	require.Equal(t, uploadBefore-1, limiter.Allowed(ratelimit.ScopeUploadUser, key, 1).Remaining)
}

type importArchiveAttachment struct {
	uid, filename, mimeType string
	content                 []byte
}

func buildSingleMemoImportArchive(t *testing.T, username, memoUID, memoContent string, attachments []importArchiveAttachment) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := memoexport.NewWriter(&buf, mustTime(t, "2026-04-01T00:00:00Z"))
	require.NoError(t, writer.WriteManifest(&memoexport.Manifest{
		Format: memoexport.Format, FormatVersion: memoexport.FormatVersion,
		Generator:  memoexport.Generator{Name: "test", Version: "1"},
		ExportTime: "2026-04-01T00:00:00Z",
		Scope:      memoexport.Scope{Kind: memoexport.ScopeKindUser, User: &memoexport.ScopeUser{Username: username}},
	}))
	record := &memoexport.Memo{
		UID: memoUID, Creator: username, CreateTime: "2026-04-01T00:00:00Z", UpdateTime: "2026-04-01T00:00:00Z",
		State: "NORMAL", Visibility: "PRIVATE", ContentPath: memoexport.ContentPath(memoUID),
	}
	for _, attachment := range attachments {
		mimeType := attachment.mimeType
		if mimeType == "" {
			mimeType = "application/octet-stream"
		}
		path := memoexport.AttachmentPath(attachment.uid, attachment.filename)
		digest, size, err := writer.WriteAttachment(path, bytes.NewReader(attachment.content))
		require.NoError(t, err)
		record.Attachments = append(record.Attachments, memoexport.Attachment{
			UID: attachment.uid, Filename: attachment.filename, Type: mimeType, Size: size, SHA256: digest, Path: path,
			CreateTime: "2026-04-01T00:00:00Z",
		})
	}
	require.NoError(t, writer.WriteMemo(record, []byte(memoContent)))
	require.NoError(t, writer.Close())
	return buf.Bytes()
}

// A valid archive may carry attachment filenames accepted by older releases.
// Import keeps the authoritative filename while mapping only the storage path
// segment onto a safe name.
func TestImportMemoExportLegacyAttachmentFilenames(t *testing.T) {
	attachments := []struct {
		uid, filename, mimeType, safeFilename string
		content                               []byte
	}{
		{uid: "legacyatt001", filename: ".env", mimeType: "application/octet-stream", safeFilename: "env", content: []byte("ENV-BYTES")},
		{uid: "legacyatt002", filename: "a/b.txt", mimeType: "text/plain", safeFilename: "a_b.txt", content: []byte("SLASH-BYTES")},
	}

	t.Run("local storage", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, "legacy-names-local")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		specs := make([]importArchiveAttachment, 0, len(attachments))
		for _, attachment := range attachments {
			specs = append(specs, importArchiveAttachment{
				uid: attachment.uid, filename: attachment.filename, mimeType: attachment.mimeType, content: attachment.content,
			})
		}
		archiveBytes := buildSingleMemoImportArchive(t, user.Username, "legacymemo1", "Legacy attachments memo", specs)
		report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(1), report.Created)
		require.Zero(t, report.Failed, "%v", report.Failures)

		for _, tc := range attachments {
			uid := tc.uid
			stored, err := ts.Store.GetAttachment(ctx, &store.FindAttachment{UID: &uid})
			require.NoError(t, err)
			require.NotNil(t, stored)
			require.Equal(t, tc.filename, stored.Filename)
			require.Equal(t, storepb.AttachmentStorageType_LOCAL, stored.StorageType)
			require.True(t, strings.HasPrefix(stored.Reference, "assets/"), stored.Reference)
			require.Equal(t, 1, strings.Count(stored.Reference, "/"), stored.Reference)
			require.NotContains(t, stored.Reference, "..")
			require.True(t, strings.HasSuffix(stored.Reference, "_"+tc.safeFilename), stored.Reference)
			blob, err := ts.Service.GetAttachmentBlob(ctx, stored)
			require.NoError(t, err)
			require.Equal(t, tc.content, blob)
		}

		exported := exportArchive(t, ts, user)
		record := archiveMemosByUID(exported)["legacymemo1"]
		require.NotNil(t, record)
		require.Len(t, record.Attachments, len(attachments))
		for index, tc := range attachments {
			require.Equal(t, tc.uid, record.Attachments[index].UID)
			require.Equal(t, tc.filename, record.Attachments[index].Filename)
			require.Equal(t, memoexport.AttachmentPath(tc.uid, tc.filename), record.Attachments[index].Path)
		}
	})

	t.Run("S3 storage", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		fake := fakes3.New(t, "legacy-import")
		storage := fakeStorage("legacy-s3", "Legacy", fake.Config("legacy-import"))
		upsertS3StorageSetting(ctx, t, ts, storage.Id, storage)

		user, err := ts.CreateRegularUser(ctx, "legacy-names-s3")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		specs := make([]importArchiveAttachment, 0, len(attachments))
		for _, attachment := range attachments {
			specs = append(specs, importArchiveAttachment{
				uid: attachment.uid, filename: attachment.filename, mimeType: attachment.mimeType, content: attachment.content,
			})
		}
		archiveBytes := buildSingleMemoImportArchive(t, user.Username, "legacymemo1", "Legacy attachments memo", specs)
		report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_SKIP)
		require.NoError(t, err)
		require.Equal(t, int32(1), report.Created)
		require.Zero(t, report.Failed, "%v", report.Failures)

		for _, tc := range attachments {
			uid := tc.uid
			stored, err := ts.Store.GetAttachment(ctx, &store.FindAttachment{UID: &uid})
			require.NoError(t, err)
			require.NotNil(t, stored)
			require.Equal(t, tc.filename, stored.Filename)
			require.Equal(t, storepb.AttachmentStorageType_S3, stored.StorageType)
			key := stored.Payload.GetS3Object().GetKey()
			require.True(t, strings.HasPrefix(key, "attachments/"), key)
			require.Equal(t, 1, strings.Count(key, "/"), key)
			require.NotContains(t, key, "..")
			require.True(t, strings.HasSuffix(key, "_"+tc.safeFilename), key)
			content, err := fake.GetObject("legacy-import", key)
			require.NoError(t, err)
			require.Equal(t, tc.content, content)
		}
	})

	t.Run("upload validation is unchanged", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, "legacy-names-upload")
		require.NoError(t, err)
		_, err = ts.Service.CreateAttachment(ts.CreateUserContext(ctx, user.ID), &apipb.CreateAttachmentRequest{
			Attachment: &apipb.Attachment{Filename: ".env", Type: "application/octet-stream", Content: []byte("ENV-BYTES")},
		})
		require.Equal(t, codes.InvalidArgument, status.Code(err))
	})
}

func TestImportMemoExportReplaceValidatesNewManagedImageReferences(t *testing.T) {
	pngBytes := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4}

	t.Run("rejects unbound managed image in replacement content and discards newly stored attachment", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, "replace-unbound")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
			MemoId: "replacememo1",
			Memo:   &apipb.Memo{Content: "original plain text", Visibility: apipb.Visibility_PRIVATE},
		})
		require.NoError(t, err)

		archiveBytes := buildSingleMemoImportArchive(
			t,
			user.Username,
			"replacememo1",
			"Updated ![missing](/file/attachments/missing0001)",
			[]importArchiveAttachment{{uid: "freshimg001", filename: "fresh.png", mimeType: "image/png", content: pngBytes}},
		)
		report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(1), report.Failed)
		require.Zero(t, report.Updated)
		require.Len(t, report.Failures, 1)
		require.Equal(t, "replacememo1", report.Failures[0].MemoUid)
		require.Contains(t, report.Failures[0].Message, "missing0001")

		memoUID := "replacememo1"
		stored, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
		require.NoError(t, err)
		require.Equal(t, "original plain text", stored.Content)

		freshUID := "freshimg001"
		orphan, err := ts.Store.GetAttachment(ctx, &store.FindAttachment{UID: &freshUID})
		require.NoError(t, err)
		require.Nil(t, orphan, "attachment stored for the failed replacement must be discarded")
	})

	t.Run("rejects invalid managed image URL in replacement content", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, "replace-invalid-url")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
			MemoId: "replacememo2",
			Memo:   &apipb.Memo{Content: "original plain text", Visibility: apipb.Visibility_PRIVATE},
		})
		require.NoError(t, err)

		archiveBytes := buildSingleMemoImportArchive(
			t,
			user.Username,
			"replacememo2",
			"![bad](/file/attachments/photo0001?thumbnail=true)",
			nil,
		)
		report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(1), report.Failed)
		require.Zero(t, report.Updated)

		memoUID := "replacememo2"
		stored, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
		require.NoError(t, err)
		require.Equal(t, "original plain text", stored.Content)
	})

	t.Run("accepts replacement content referencing a newly imported image attachment", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		ctx := context.Background()
		user, err := ts.CreateRegularUser(ctx, "replace-valid-inline")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
			MemoId: "replacememo3",
			Memo:   &apipb.Memo{Content: "original plain text", Visibility: apipb.Visibility_PRIVATE},
		})
		require.NoError(t, err)

		archiveBytes := buildSingleMemoImportArchive(
			t,
			user.Username,
			"replacememo3",
			"See ![photo](/file/attachments/newphoto001)",
			[]importArchiveAttachment{{uid: "newphoto001", filename: "photo.png", mimeType: "image/png", content: pngBytes}},
		)
		report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_REPLACE)
		require.NoError(t, err)
		require.Equal(t, int32(1), report.Updated, "%v", report.Failures)
		require.Zero(t, report.Failed)

		memoUID := "replacememo3"
		stored, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
		require.NoError(t, err)
		require.Equal(t, "See ![photo](/file/attachments/newphoto001)", stored.Content)

		attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &stored.ID})
		require.NoError(t, err)
		require.Len(t, attachments, 1)
		require.Equal(t, "newphoto001", attachments[0].UID)
	})
}

// An imported attachment gets a new UID when its archive UID is taken. The
// images in the memo's text must follow it, or the memo cannot be stored.
func TestImportMemoExportKeepsInlineImagesOfRenamedAttachments(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ts.Profile.InstanceURL = "https://memos.example.com"
	ctx := context.Background()
	pngBytes := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4}
	const content = "![relative](/file/attachments/photo0001/photo.png) ![absolute](https://memos.example.com/file/attachments/photo0001)\n\n" +
		"![reference][photo] ![elsewhere](https://other.example.com/file/attachments/photo0001) `/file/attachments/photo0001`\n\n" +
		"[link][file]\n\n[photo]: /file/attachments/photo0001\n[file]: /file/attachments/photo0001\n"
	expected := func(uid string) string {
		return "![relative](/file/attachments/" + uid + "/photo.png) ![absolute](https://memos.example.com/file/attachments/" + uid + ")\n\n" +
			"![reference][photo] ![elsewhere](https://other.example.com/file/attachments/photo0001) `/file/attachments/photo0001`\n\n" +
			"[link][file]\n\n[photo]: /file/attachments/" + uid + "\n[file]: /file/attachments/photo0001\n"
	}
	archiveBytes := buildSingleMemoImportArchive(t, "owner", "inlinememo1", content,
		[]importArchiveAttachment{{uid: "photo0001", filename: "photo.png", mimeType: "image/png", content: pngBytes}})

	owner, err := ts.CreateRegularUser(ctx, "owner")
	require.NoError(t, err)
	importer, err := ts.CreateRegularUser(ctx, "importer")
	require.NoError(t, err)
	importAs := func(user *store.User, policy apipb.ImportMemosRequest_ConflictPolicy) *apipb.ImportMemosReport {
		report, err := ts.Service.ImportMemoExport(ts.CreateUserContext(ctx, user.ID), user, readArchive(t, archiveBytes), policy)
		require.NoError(t, err)
		require.Zero(t, report.Failed, "%v", report.Failures)
		return report
	}
	// requireMemos checks that every memo of user shows its own copy of the photo.
	requireMemos := func(user *store.User, count int) {
		memos, err := ts.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &user.ID})
		require.NoError(t, err)
		require.Len(t, memos, count)
		for _, memo := range memos {
			attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &memo.ID})
			require.NoError(t, err)
			require.Len(t, attachments, 1)
			require.Equal(t, expected(attachments[0].UID), memo.Content)
			blob, err := ts.Service.GetAttachmentBlob(ctx, attachments[0])
			require.NoError(t, err)
			require.Equal(t, pngBytes, blob)
		}
	}

	require.Equal(t, int32(1), importAs(owner, apipb.ImportMemosRequest_SKIP).Created)
	memoUID := "inlinememo1"
	original, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
	require.NoError(t, err)
	require.Equal(t, content, original.Content, "content is stored as it is while the UIDs are free")

	require.Equal(t, int32(1), importAs(owner, apipb.ImportMemosRequest_DUPLICATE).Created)
	require.Equal(t, int32(1), importAs(owner, apipb.ImportMemosRequest_DUPLICATE).Created)
	requireMemos(owner, 3)

	require.Equal(t, int32(1), importAs(importer, apipb.ImportMemosRequest_SKIP).Created)
	requireMemos(importer, 1)
	require.Equal(t, int32(1), importAs(importer, apipb.ImportMemosRequest_REPLACE).Updated)
	requireMemos(importer, 1)
}

// A new attachment UID can be longer than the archive's. A memo that no longer
// fits the content limit with it is refused, or it could never be edited again.
func TestImportMemoExportChecksContentSizeWithRenamedAttachments(t *testing.T) {
	const reference = "![photo](/file/attachments/p1)"
	growth := len(shortuuid.New()) - len("p1")
	for _, tc := range []struct {
		name   string
		size   int
		failed int32
	}{
		{name: "fits", size: 8192 - growth},
		{name: "too large", size: 8192 - growth + 1, failed: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts := NewTestService(t)
			defer ts.Cleanup()
			ctx := context.Background()
			user, err := ts.CreateRegularUser(ctx, "size-owner")
			require.NoError(t, err)
			userCtx := ts.CreateUserContext(ctx, user.ID)
			content := reference + strings.Repeat("a", tc.size-len(reference))
			archiveBytes := buildSingleMemoImportArchive(t, user.Username, "sizememo1", content,
				[]importArchiveAttachment{{uid: "p1", filename: "photo.png", mimeType: "image/png", content: []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}}})
			_, err = ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_SKIP)
			require.NoError(t, err)

			report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), apipb.ImportMemosRequest_DUPLICATE)
			require.NoError(t, err)
			require.Equal(t, tc.failed, report.Failed, "%v", report.Failures)
			require.Equal(t, 1-tc.failed, report.Created)
			// The copy's attachment is removed again when the copy is refused.
			attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{CreatorID: &user.ID})
			require.NoError(t, err)
			require.Len(t, attachments, 2-int(tc.failed))
		})
	}
}

func TestImportMemosBindFailureKeepsPreexistingAttachment(t *testing.T) {
	for _, tc := range []struct {
		name    string
		replace bool
	}{
		{name: "create failure keeps preexisting unlinked attachment", replace: false},
		{name: "replace failure keeps preexisting unlinked attachment", replace: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts := NewTestService(t)
			defer ts.Cleanup()
			ctx := context.Background()
			user, err := ts.CreateRegularUser(ctx, "bind-keeper")
			require.NoError(t, err)
			userCtx := ts.CreateUserContext(ctx, user.ID)

			if tc.replace {
				_, err = ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
					MemoId: "bindfail001",
					Memo:   &apipb.Memo{Content: "existing memo", Visibility: apipb.Visibility_PRIVATE},
				})
				require.NoError(t, err)
			}

			existingContent := []byte("preexisting unlinked bytes")
			existingAttachment, err := ts.Service.CreateAttachment(userCtx, &apipb.CreateAttachmentRequest{
				AttachmentId: "keepbind001",
				Attachment:   &apipb.Attachment{Filename: "keep.bin", Type: "application/octet-stream", Content: existingContent},
			})
			require.NoError(t, err)

			archiveBytes := buildSingleMemoImportArchive(
				t,
				user.Username,
				"bindfail001",
				"Broken ![missing](/file/attachments/missing0002)",
				[]importArchiveAttachment{
					{uid: "keepbind001", filename: "keep.bin", mimeType: "application/octet-stream", content: existingContent},
					{uid: "freshbind01", filename: "fresh.bin", mimeType: "application/octet-stream", content: []byte("new bytes")},
				},
			)
			policy := apipb.ImportMemosRequest_SKIP
			if tc.replace {
				policy = apipb.ImportMemosRequest_REPLACE
			}
			report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, archiveBytes), policy)
			require.NoError(t, err)
			require.Equal(t, int32(1), report.Failed)
			require.Zero(t, report.Created)
			require.Zero(t, report.Updated)

			kept, err := ts.Service.GetAttachment(userCtx, &apipb.GetAttachmentRequest{Name: existingAttachment.Name})
			require.NoError(t, err, "preexisting unlinked attachment must survive bind failure")
			require.Equal(t, existingAttachment.Name, kept.Name)

			freshUID := "freshbind01"
			discarded, err := ts.Store.GetAttachment(ctx, &store.FindAttachment{UID: &freshUID})
			require.NoError(t, err)
			require.Nil(t, discarded, "attachment newly stored during the failed import must be discarded")
		})
	}
}

func TestImportMemoExportRejectsUnsafeExternalAttachmentLinks(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "extlink")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	badLinks := []string{
		"javascript:alert(1)",
		"JAVASCRIPT:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"//evil.example/a.pdf",
		"https:///no-host",
		" https://files.example.com/spec.pdf",
	}

	var buf bytes.Buffer
	writer := memoexport.NewWriter(&buf, mustTime(t, "2026-04-01T00:00:00Z"))
	require.NoError(t, writer.WriteManifest(&memoexport.Manifest{
		Format: memoexport.Format, FormatVersion: memoexport.FormatVersion,
		Generator:  memoexport.Generator{Name: "test", Version: "1"},
		ExportTime: "2026-04-01T00:00:00Z",
		Scope:      memoexport.Scope{Kind: memoexport.ScopeKindUser, User: &memoexport.ScopeUser{Username: user.Username}},
	}))

	writeExtMemo := func(memoUID, attUID, link string) {
		record := &memoexport.Memo{
			UID: memoUID, Creator: user.Username,
			CreateTime: "2026-04-01T00:00:00Z", UpdateTime: "2026-04-01T00:00:00Z",
			State: "NORMAL", Visibility: "PRIVATE", ContentPath: memoexport.ContentPath(memoUID),
			Attachments: []memoexport.Attachment{{
				UID: attUID, Filename: "spec.pdf", Type: "application/pdf",
				Size: 128, ExternalLink: link, CreateTime: "2026-04-01T00:00:00Z",
			}},
		}
		require.NoError(t, writer.WriteMemo(record, []byte("memo with external attachment")))
	}

	for idx, link := range badLinks {
		writeExtMemo("badextmemo"+strconv.Itoa(idx), "badextatt"+strconv.Itoa(idx), link)
	}
	writeExtMemo("goodextmemo", "goodextatt", "https://files.example.com/spec.pdf")
	require.NoError(t, writer.Close())

	report, err := ts.Service.ImportMemoExport(userCtx, user, readArchive(t, buf.Bytes()), apipb.ImportMemosRequest_SKIP)
	require.NoError(t, err)
	require.Equal(t, int32(1), report.Created)
	require.Equal(t, int32(len(badLinks)), report.Failed)
	require.Len(t, report.Failures, len(badLinks))
	for _, failure := range report.Failures {
		require.Contains(t, failure.Message, "external link")
	}

	attachments, err := ts.Store.ListAttachments(ctx, &store.FindAttachment{CreatorID: &user.ID})
	require.NoError(t, err)
	require.Len(t, attachments, 1)
	require.Equal(t, "https://files.example.com/spec.pdf", attachments[0].Reference)
}
