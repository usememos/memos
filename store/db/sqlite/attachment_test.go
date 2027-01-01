package sqlite

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/store"
)

// TestAttachmentMetadataQueriesSkipBlob checks that attachment lists and storage
// usage are answered from an index alone. SQLite reaches the columns after blob
// only through the blob's overflow pages, so a selected column that is missing
// from the index makes every list read every stored file.
func TestAttachmentMetadataQueriesSkipBlob(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	profile := &profile.Profile{DSN: filepath.Join(t.TempDir(), "memos.db"), Driver: "sqlite"}
	driver, err := NewDB(profile)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, driver.Close()) })
	require.NoError(t, store.New(driver, profile).Migrate(ctx))

	userID, limit := int32(1), 51
	access := &store.MemoAccessScope{UserID: &userID, AllowPublic: true, AllowProtected: true}
	list := func(find *store.FindAttachment) (string, []any) {
		query, args, err := listAttachmentsQuery(ctx, find)
		require.NoError(t, err)
		return query, args
	}
	page, pageArgs := list(&store.FindAttachment{Access: access, Limit: &limit})
	unattached, unattachedArgs := list(&store.FindAttachment{Access: access, Limit: &limit, Filters: []string{"memo_id == null"}})
	memos, memosArgs := list(&store.FindAttachment{MemoIDList: []int32{1, 2}})

	for _, tc := range []struct {
		name, query, index string
		args               []any
	}{
		{"attachments page", page, "idx_attachment_metadata", pageArgs},
		{"unattached files", unattached, "idx_attachment_metadata", unattachedArgs},
		{"attachments of memos", memos, "idx_attachment_metadata", memosArgs},
		{"storage usage", attachmentStorageUsageQuery, "idx_attachment_creator_id_size", []any{userID}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := driver.GetDB().QueryContext(ctx, "EXPLAIN QUERY PLAN "+tc.query, tc.args...)
			require.NoError(t, err)
			defer rows.Close()
			var reads []string
			for rows.Next() {
				var id, parent, unused int
				var detail string
				require.NoError(t, rows.Scan(&id, &parent, &unused, &detail))
				if step := strings.Fields(detail); len(step) > 1 && step[1] == "attachment" {
					reads = append(reads, detail)
				}
			}
			require.NoError(t, rows.Err())
			require.NotEmpty(t, reads)
			for _, read := range reads {
				require.Contains(t, read, "USING COVERING INDEX "+tc.index+" ")
			}
		})
	}
}
