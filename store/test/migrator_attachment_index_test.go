package test

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func attachmentLookupIndex(driver string) string {
	if driver == "postgres" {
		return "idx_attachment_memo_id"
	}
	return "idx_attachment_memo_id_type"
}

// TestMigrationAttachmentIndex preserves attachment data through the index upgrade and a restart.
func TestMigrationAttachmentIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	t.Cleanup(func() { require.NoError(t, ts.Close()) })
	driver := getDriverFromEnv()
	user, err := createTestingHostUser(ctx, ts)
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{UID: "index-upgrade", CreatorID: user.ID, Content: "preserved", Visibility: store.Private})
	require.NoError(t, err)
	attachment, err := ts.CreateAttachment(ctx, &store.Attachment{
		UID: "index-attachment", CreatorID: user.ID, MemoID: &memo.ID,
		Type: "image/png", Blob: []byte("preserved blob"), Size: 14, StorageType: storepb.AttachmentStorageType_ATTACHMENT_STORAGE_TYPE_UNSPECIFIED,
	})
	require.NoError(t, err)

	freshIndexes := sqliteAttachmentIndexes(ctx, t, ts, driver)
	query := "DROP INDEX " + attachmentLookupIndex(driver)
	if driver == "mysql" {
		query += " ON attachment"
	}
	_, err = ts.GetDriver().GetDB().ExecContext(ctx, query)
	require.NoError(t, err)
	if driver == "sqlite" {
		for _, statement := range []string{
			"DROP INDEX idx_attachment_creator_id_size",
			"DROP INDEX idx_attachment_metadata",
			"CREATE INDEX idx_attachment_creator_id ON attachment(creator_id)",
		} {
			_, err = ts.GetDriver().GetDB().ExecContext(ctx, statement)
			require.NoError(t, err)
		}
	}
	// Schema 26.10.1 also predates the memo_embedding table.
	_, err = ts.GetDriver().GetDB().ExecContext(ctx, "DROP TABLE memo_embedding")
	require.NoError(t, err)
	_, err = ts.GetDriver().GetDB().ExecContext(ctx, "ALTER TABLE space_member DROP COLUMN sort_order")
	require.NoError(t, err)
	setSchemaVersion(ctx, t, ts, "26.10.1")
	require.NoError(t, ts.Migrate(ctx))
	requireLookupIndexes(ctx, t, ts, driver)
	require.Equal(t, freshIndexes, sqliteAttachmentIndexes(ctx, t, ts, driver), "an upgrade must end with the indexes of a fresh install")
	require.NoError(t, ts.Migrate(ctx), "a completed upgrade can restart")
	setting, err := ts.GetUncachedInstanceSetting(ctx, &store.FindInstanceSetting{Name: "BASIC"})
	require.NoError(t, err)
	require.Equal(t, "27.1.1", setting.GetBasicSetting().SchemaVersion)
	stored, err := ts.GetAttachment(ctx, &store.FindAttachment{ID: &attachment.ID, GetBlob: true})
	require.NoError(t, err)
	require.Equal(t, []byte("preserved blob"), stored.Blob)
	require.Equal(t, attachment.MemoID, stored.MemoID)
}

// sqliteAttachmentIndexes returns the attachment index definitions, or nothing
// for other drivers.
func sqliteAttachmentIndexes(ctx context.Context, t *testing.T, ts *store.Store, driver string) []string {
	t.Helper()
	if driver != "sqlite" {
		return nil
	}
	rows, err := ts.GetDriver().GetDB().QueryContext(ctx, "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'attachment' AND sql IS NOT NULL ORDER BY name")
	require.NoError(t, err)
	defer rows.Close()
	var indexes []string
	for rows.Next() {
		var index string
		require.NoError(t, rows.Scan(&index))
		indexes = append(indexes, index)
	}
	require.NoError(t, rows.Err())
	return indexes
}

// TestMigrationAttachmentLongType preserves PostgreSQL's unbounded MIME field
// on both fresh installations and upgrades, without a B-tree entry-size failure.
func TestMigrationAttachmentLongType(t *testing.T) {
	if getDriverFromEnv() != "postgres" {
		t.Skip("PostgreSQL stores the attachment type as unbounded text")
	}
	var mime strings.Builder
	mime.WriteString("application/")
	for i := range 256 {
		fmt.Fprintf(&mime, "%x", sha256.Sum256([]byte(fmt.Sprint(i))))
	}
	for _, upgrade := range []bool{false, true} {
		t.Run(fmt.Sprintf("upgrade=%t", upgrade), func(t *testing.T) {
			ctx := context.Background()
			ts := NewTestingStore(ctx, t)
			t.Cleanup(func() { require.NoError(t, ts.Close()) })
			user, err := createTestingHostUser(ctx, ts)
			require.NoError(t, err)
			if upgrade {
				_, err := ts.GetDriver().GetDB().ExecContext(ctx, "DROP INDEX "+attachmentLookupIndex("postgres"))
				require.NoError(t, err)
				_, err = ts.GetDriver().GetDB().ExecContext(ctx, "ALTER TABLE space_member DROP COLUMN sort_order")
				require.NoError(t, err)
				setSchemaVersion(ctx, t, ts, "26.10.1")
			}
			attachment, err := ts.CreateAttachment(ctx, &store.Attachment{UID: "long-type", CreatorID: user.ID, Type: mime.String()})
			require.NoError(t, err)
			require.NoError(t, ts.Migrate(ctx))
			requireLookupIndexes(ctx, t, ts, "postgres")
			stored, err := ts.GetAttachment(ctx, &store.FindAttachment{ID: &attachment.ID})
			require.NoError(t, err)
			require.Equal(t, mime.String(), stored.Type)
		})
	}
}
