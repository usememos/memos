package frontend

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/httphandler"
	"github.com/usememos/memos/internal/profile"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

const previewInstanceURL = "https://memos.example.com"

func TestParseMemoPagePath(t *testing.T) {
	tests := []struct {
		path string
		page memoPage
		ok   bool
	}{
		{path: "/memos/abc", page: memoPage{uid: "abc"}, ok: true},
		{path: "/memos/abc/", page: memoPage{uid: "abc"}, ok: true},
		{path: "/memos/shares/token", page: memoPage{shareToken: "token"}, ok: true},
		{path: "/memos/shares/token/", page: memoPage{shareToken: "token"}, ok: true},
		{path: "/memos"},
		{path: "/memos/"},
		{path: "/memos/abc/edit"},
		{path: "/memos/shares/token/extra"},
		{path: "/explore"},
	}
	for _, tt := range tests {
		page, ok := parseMemoPagePath(tt.path)
		require.Equal(t, tt.ok, ok, tt.path)
		require.Equal(t, tt.page, page, tt.path)
	}
}

func TestFrontendService_PublicMemoPreview(t *testing.T) {
	ctx := context.Background()
	fixture := newPreviewFixture(ctx, t, previewInstanceURL, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC)
	memo := fixture.createMemo(ctx, t, &store.Memo{
		UID:        "launchnotes",
		Content:    "# Launch notes\n\nWe shipped <script>alert(\"hi\")</script> today. " + strings.Repeat("word ", 60),
		Visibility: store.Public,
		Payload:    &storepb.MemoPayload{Property: &storepb.MemoPayload_Property{Title: "Launch notes"}},
	})
	fixture.createAttachment(ctx, t, memo, "notes", "application/pdf")
	fixture.createAttachment(ctx, t, memo, "photo", "image/png")

	body := fixture.get(t, "/memos/launchnotes")

	require.Contains(t, body, "<title>Launch notes</title>")
	require.Contains(t, body, `<meta property="og:title" content="Launch notes" />`)
	require.Contains(t, body, `<meta property="og:site_name" content="Memos" />`)
	require.Contains(t, body, `<meta property="og:url" content="https://memos.example.com/memos/launchnotes" />`)
	require.Contains(t, body, `<meta property="og:image" content="https://memos.example.com/file/attachments/photo?thumbnail=true" />`)
	require.Contains(t, body, `<meta name="twitter:card" content="summary_large_image" />`)
	require.Contains(t, body, `<meta property="og:description" content="We shipped`)
	require.Contains(t, body, "…")
	require.NotContains(t, body, "<script>alert")
	require.NotContains(t, body, "noindex")
}

func TestFrontendService_MemoPreviewEscapesContent(t *testing.T) {
	ctx := context.Background()
	fixture := newPreviewFixture(ctx, t, previewInstanceURL, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC)
	fixture.createMemo(ctx, t, &store.Memo{
		UID:        "quoted",
		Content:    `a "quoted" & <b>bold</b> line`,
		Visibility: store.Public,
		Payload:    &storepb.MemoPayload{Property: &storepb.MemoPayload_Property{Title: `</title><script>"`}},
	})

	body := fixture.get(t, "/memos/quoted")

	require.Contains(t, body, "<title>&lt;/title&gt;&lt;script&gt;&#34;</title>")
	require.Contains(t, body, "a &#34;quoted&#34; &amp; ")
	require.NotContains(t, body, "<script>")
}

func TestFrontendService_MemoPreviewWithoutInstanceURL(t *testing.T) {
	ctx := context.Background()
	fixture := newPreviewFixture(ctx, t, "", storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC)
	memo := fixture.createMemo(ctx, t, &store.Memo{UID: "relative", Content: "plain memo", Visibility: store.Public})
	fixture.createAttachment(ctx, t, memo, "photo", "image/png")

	body := fixture.get(t, "/memos/relative")

	require.Contains(t, body, `<meta property="og:title" content="Memos" />`)
	require.Contains(t, body, `<meta property="og:description" content="plain memo" />`)
	require.Contains(t, body, `<meta name="twitter:card" content="summary" />`)
	require.NotContains(t, body, "og:url")
	require.NotContains(t, body, "og:image")
}

func TestFrontendService_NoPreviewForUnreadableMemo(t *testing.T) {
	ctx := context.Background()

	tests := []struct {
		name       string
		accessMode storepb.InstanceAccessMode
		visibility store.Visibility
		archived   bool
	}{
		{name: "private memo", accessMode: storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC, visibility: store.Private},
		{name: "protected memo", accessMode: storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC, visibility: store.Protected},
		{name: "archived public memo", accessMode: storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PUBLIC, visibility: store.Public, archived: true},
		{name: "public memo on a private instance", accessMode: storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PRIVATE, visibility: store.Public},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fixture := newPreviewFixture(ctx, t, previewInstanceURL, tt.accessMode)
			memo := fixture.createMemo(ctx, t, &store.Memo{UID: "hidden", Content: "secret words", Visibility: tt.visibility})
			if tt.archived {
				archived := store.Archived
				require.NoError(t, fixture.store.UpdateMemo(ctx, &store.UpdateMemo{ID: memo.ID, RowStatus: &archived}))
			}

			// The response is the same as for a memo that does not exist.
			require.Equal(t, fixture.get(t, "/memos/missing"), fixture.get(t, "/memos/hidden"))
		})
	}
}

func TestFrontendService_ShareLinkPreview(t *testing.T) {
	ctx := context.Background()
	// A share link works on a private instance, and so does its preview.
	fixture := newPreviewFixture(ctx, t, previewInstanceURL, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PRIVATE)
	memo := fixture.createMemo(ctx, t, &store.Memo{UID: "shared", Content: "shared words", Visibility: store.Private})
	fixture.createAttachment(ctx, t, memo, "photo", "image/jpeg")
	fixture.createShare(ctx, t, memo, "livetoken", nil)
	expiredSec := time.Now().Add(-time.Hour).Unix()
	fixture.createShare(ctx, t, memo, "oldtoken", &expiredSec)

	body := fixture.get(t, "/memos/shares/livetoken")
	require.Contains(t, body, `<meta name="robots" content="noindex" />`)
	require.Contains(t, body, `<meta property="og:description" content="shared words" />`)
	require.Contains(t, body, `<meta property="og:url" content="https://memos.example.com/memos/shares/livetoken" />`)
	require.Contains(t, body,
		`<meta property="og:image" content="https://memos.example.com/file/attachments/photo?thumbnail=true&amp;share_token=livetoken" />`)

	for _, path := range []string{"/memos/shares/oldtoken", "/memos/shares/unknown"} {
		body := fixture.get(t, path)
		require.Contains(t, body, `<meta name="robots" content="noindex" />`, path)
		require.NotContains(t, body, "shared words", path)
		require.NotContains(t, body, "og:", path)
	}

	// The token is what grants the preview, not the memo's own address.
	require.NotContains(t, fixture.get(t, "/memos/shared"), "shared words")
}

type previewFixture struct {
	store   *store.Store
	handler http.Handler
	userID  int32
}

func newPreviewFixture(ctx context.Context, t *testing.T, instanceURL string, mode storepb.InstanceAccessMode) *previewFixture {
	t.Helper()
	testStore := teststore.NewTestingStore(ctx, t)
	setFrontendAccessMode(ctx, t, testStore, mode)
	user, err := testStore.CreateUser(ctx, &store.User{Username: "preview-owner", Role: store.RoleUser, Email: "owner@example.com"})
	require.NoError(t, err)

	mux := http.NewServeMux()
	NewFrontendService(&profile.Profile{InstanceURL: instanceURL}, testStore).Serve(ctx, mux, http.HandlerFunc(httphandler.NotFound))
	return &previewFixture{store: testStore, handler: mux, userID: user.ID}
}

func (f *previewFixture) createMemo(ctx context.Context, t *testing.T, memo *store.Memo) *store.Memo {
	t.Helper()
	memo.CreatorID = f.userID
	created, err := f.store.CreateMemo(ctx, memo)
	require.NoError(t, err)
	return created
}

func (f *previewFixture) createAttachment(ctx context.Context, t *testing.T, memo *store.Memo, uid, contentType string) {
	t.Helper()
	_, err := f.store.CreateAttachment(ctx, &store.Attachment{
		UID:       uid,
		CreatorID: f.userID,
		MemoID:    &memo.ID,
		Filename:  uid,
		Type:      contentType,
		Blob:      []byte("data"),
		Size:      4,
	})
	require.NoError(t, err)
}

func (f *previewFixture) createShare(ctx context.Context, t *testing.T, memo *store.Memo, token string, expiresTs *int64) {
	t.Helper()
	_, err := f.store.CreateMemoShare(ctx, &store.MemoShare{UID: token, MemoID: memo.ID, CreatorID: f.userID, ExpiresTs: expiresTs})
	require.NoError(t, err)
}

func (f *previewFixture) get(t *testing.T, path string) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	require.Equal(t, http.StatusOK, recorder.Code)
	require.Contains(t, recorder.Header().Get("Content-Type"), "text/html")
	require.Equal(t, frontendHTMLCacheControl, recorder.Header().Get("Cache-Control"))
	return recorder.Body.String()
}
