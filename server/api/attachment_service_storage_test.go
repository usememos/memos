package api

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/profile"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func TestConvertAttachmentFromStoreHidesManagedStorageReference(t *testing.T) {
	s3Attachment := &store.Attachment{
		UID:         "s3-image",
		Filename:    "image.png",
		Type:        "image/png",
		StorageType: storepb.AttachmentStorageType_S3,
		Reference:   "https://s3.example.com/presigned-secret",
	}
	require.Empty(t, convertAttachmentFromStore(s3Attachment).ExternalLink)

	externalAttachment := &store.Attachment{
		UID:         "external-image",
		Filename:    "image.png",
		Type:        "image/png",
		StorageType: storepb.AttachmentStorageType_EXTERNAL,
		Reference:   "https://cdn.example.com/image.png",
	}
	require.Equal(t, externalAttachment.Reference, convertAttachmentFromStore(externalAttachment).ExternalLink)
}

// blockingReader parks the first Read until release is closed, so a test can
// hold an upload mid-stream after its storage path has been chosen.
type blockingReader struct {
	once    sync.Once
	started chan struct{}
	release chan struct{}
	content io.Reader
}

func (r *blockingReader) Read(p []byte) (int, error) {
	r.once.Do(func() {
		close(r.started)
		<-r.release
	})
	return r.content.Read(p)
}

// Two uploads of the same filename under a template without {uuid} must not
// share a local path, even when the second one starts while the first is
// still streaming its content.
func TestSaveAttachmentContentKeepsConcurrentSameNameLocalUploadsApart(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	instanceProfile := &profile.Profile{Data: dataDir}
	setting := &storepb.InstanceStorageSetting{
		FilepathTemplate: "assets/{filename}",
		Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
		DefaultStorageId: "local",
	}

	slow := &blockingReader{
		started: make(chan struct{}),
		release: make(chan struct{}),
		content: strings.NewReader("first upload"),
	}
	first := &store.Attachment{UID: "first-uid", Filename: "image.png", Type: "image/png"}
	firstErr := make(chan error, 1)
	go func() {
		firstErr <- saveAttachmentContent(ctx, instanceProfile, nil, first, setting, slow)
	}()
	select {
	case <-slow.started:
	case err := <-firstErr:
		require.FailNow(t, "first upload returned before reading its content", "%v", err)
	case <-time.After(10 * time.Second):
		require.FailNow(t, "first upload never started reading its content")
	}

	second := &store.Attachment{UID: "second-uid", Filename: "image.png", Type: "image/png"}
	require.NoError(t, saveAttachmentContent(ctx, instanceProfile, nil, second, setting, strings.NewReader("second upload")))
	close(slow.release)
	require.NoError(t, <-firstErr)

	require.NotEqual(t, first.Reference, second.Reference)
	for _, tc := range []struct {
		attachment *store.Attachment
		content    string
	}{
		{first, "first upload"},
		{second, "second upload"},
	} {
		path := filepath.FromSlash(tc.attachment.Reference)
		if !filepath.IsAbs(path) {
			path = filepath.Join(dataDir, path)
		}
		stored, err := os.ReadFile(path)
		require.NoError(t, err)
		require.Equal(t, tc.content, string(stored), tc.attachment.UID)
	}
}

func TestSaveAttachmentContentStoresRelativeReference(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	instanceProfile := &profile.Profile{Data: dataDir}

	t.Run("relative template", func(t *testing.T) {
		setting := &storepb.InstanceStorageSetting{
			FilepathTemplate: "assets/{filename}",
			Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
			DefaultStorageId: "local",
		}
		first := &store.Attachment{UID: "first-uid", Filename: "image.png", Type: "image/png"}
		require.NoError(t, saveAttachmentContent(ctx, instanceProfile, nil, first, setting, strings.NewReader("first")))
		require.Equal(t, "assets/image.png", first.Reference)

		second := &store.Attachment{UID: "second-uid", Filename: "image.png", Type: "image/png"}
		require.NoError(t, saveAttachmentContent(ctx, instanceProfile, nil, second, setting, strings.NewReader("second")))
		require.Equal(t, "assets/image_second-uid.png", second.Reference)
	})

	t.Run("absolute template", func(t *testing.T) {
		externalDir := t.TempDir()
		setting := &storepb.InstanceStorageSetting{
			FilepathTemplate: filepath.Join(externalDir, "{filename}"),
			Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
			DefaultStorageId: "local",
		}
		att := &store.Attachment{UID: "abs-uid", Filename: "doc.txt", Type: "text/plain"}
		require.NoError(t, saveAttachmentContent(ctx, instanceProfile, nil, att, setting, strings.NewReader("hello")))
		require.Equal(t, filepath.ToSlash(filepath.Join(externalDir, "doc.txt")), att.Reference)
	})
}

func TestSaveAttachmentContentCustomTemplateFilenameBudget(t *testing.T) {
	prefix := strings.Repeat("p", 80)
	instanceProfile := &profile.Profile{Data: t.TempDir()}
	setting := &storepb.InstanceStorageSetting{
		FilepathTemplate: "assets/" + prefix + "{filename}",
		Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
		DefaultStorageId: "local",
	}
	save := func(uid, filename string) string {
		t.Helper()
		att := &store.Attachment{UID: uid, Filename: filename, Type: "text/plain"}
		require.NoError(t, saveAttachmentContent(t.Context(), instanceProfile, nil, att, setting, strings.NewReader(uid)))
		return att.Reference
	}

	// Each name fits on its own. The UID suffix would make the duplicate too long.
	stem := strings.Repeat("x", 156)
	require.Equal(t, "assets/"+prefix+stem+"a.txt", save("first", stem+"a.txt"))
	require.Equal(t, "assets/"+prefix+stem+"b.txt", save("second", stem+"b.txt"))
	uid := strings.Repeat("c", 22)
	duplicate := save(uid, stem+"a.txt")
	require.Len(t, filepath.Base(duplicate), 255)
	require.True(t, strings.HasSuffix(duplicate, ".txt"))
	require.NotContains(t, duplicate, uid)
}

func TestSaveAttachmentContentLongFilenameInDirectory(t *testing.T) {
	instanceProfile := &profile.Profile{Data: t.TempDir()}
	setting := &storepb.InstanceStorageSetting{
		FilepathTemplate: "assets/{filename}/file.bin",
		Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
		DefaultStorageId: "local",
	}
	name := strings.Repeat("a", 300) + ".txt"
	att := &store.Attachment{UID: "long-directory", Filename: name, Type: "text/plain"}
	require.NoError(t, saveAttachmentContent(t.Context(), instanceProfile, nil, att, setting, strings.NewReader("data")))
	require.Equal(t, name, att.Filename)
	require.True(t, strings.HasSuffix(att.Reference, ".txt/file.bin"))
	require.FileExists(t, filepath.Join(instanceProfile.Data, att.Reference))
}

func TestSaveAttachmentContentLocalLongFilename(t *testing.T) {
	ctx := context.Background()

	for name, filename := range map[string]string{
		"ascii one byte past the limit": strings.Repeat("a", 204) + ".txt",
		"ascii far past the limit":      strings.Repeat("a", 300) + ".txt",
		"cjk":                           strings.Repeat("读书笔记", 18) + ".txt",
		"cjk without extension":         strings.Repeat("读书笔记", 40),
		"extension longer than the cap": "a." + strings.Repeat("b", 300),
	} {
		t.Run(name, func(t *testing.T) {
			instanceProfile := &profile.Profile{Data: t.TempDir()}
			for template, uids := range map[string][]string{
				"":                  {"default-uid-0000-0000-0000-000000001"},
				"assets/{filename}": {"first-uid-00000-0000-0000-0000000001", "second-uid-0000-0000-0000-0000000002"},
			} {
				setting := &storepb.InstanceStorageSetting{
					FilepathTemplate: template,
					Storages:         []*storepb.Storage{{Id: "local", Type: storepb.StorageType_STORAGE_TYPE_LOCAL}},
					DefaultStorageId: "local",
				}
				var previous string
				for _, uid := range uids {
					att := &store.Attachment{UID: uid, Filename: filename, Type: "text/plain"}
					require.NoError(t, saveAttachmentContent(ctx, instanceProfile, nil, att, setting, strings.NewReader("x")))
					require.Equal(t, filename, att.Filename)
					require.True(t, utf8.ValidString(att.Reference))
					stored := filepath.Join(instanceProfile.Data, filepath.FromSlash(att.Reference))
					require.LessOrEqual(t, len(filepath.Base(stored)), 255)
					require.NotEqual(t, previous, stored)
					previous = stored
					if strings.HasSuffix(filename, ".txt") {
						require.True(t, strings.HasSuffix(stored, ".txt"))
					}
					content, err := os.ReadFile(stored)
					require.NoError(t, err)
					require.Equal(t, "x", string(content))
				}
			}
		})
	}
}

func TestFitLocalAttachmentName(t *testing.T) {
	exact := strings.Repeat("a", 251) + ".txt"
	require.Equal(t, exact, fitLocalAttachmentName(exact))

	long := strings.Repeat("a", 300) + ".txt"
	shortened := fitLocalAttachmentName(long)
	require.Len(t, shortened, maxStorageFilenameBytes)
	require.True(t, strings.HasSuffix(shortened, ".txt"))
	require.NotEqual(t, shortened, fitLocalAttachmentName(long))

	cjk := fitLocalAttachmentName(strings.Repeat("读", 100) + ".png")
	require.LessOrEqual(t, len(cjk), maxStorageFilenameBytes)
	require.True(t, utf8.ValidString(cjk))
	require.True(t, strings.HasSuffix(cjk, ".png"))

	noExt := fitLocalAttachmentName("a." + strings.Repeat("b", 300))
	require.Len(t, noExt, maxStorageFilenameBytes)
	require.True(t, strings.HasPrefix(noExt, "a."))
}
