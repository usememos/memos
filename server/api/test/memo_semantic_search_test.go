package test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/usememos/memos/core/memoembedding"
	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

// fakeEmbedder is an OpenAI-compatible embeddings endpoint that embeds a text
// as its letter counts, so texts sharing letters are close in meaning.
type fakeEmbedder struct {
	server *httptest.Server
	failed bool
}

func newFakeEmbedder(t *testing.T) *fakeEmbedder {
	f := &fakeEmbedder{}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if f.failed {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		require.Equal(t, "/v1/embeddings", r.URL.Path)
		var body struct {
			Input []string `json:"input"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		data := []map[string]any{}
		for i, text := range body.Input {
			vector := make([]float64, 26)
			for _, c := range strings.ToLower(text) {
				if c >= 'a' && c <= 'z' {
					vector[c-'a']++
				}
			}
			vector[0] += 0.01
			data = append(data, map[string]any{"object": "embedding", "index": i, "embedding": vector})
		}
		w.Header().Set("Content-Type", "application/json")
		require.NoError(t, json.NewEncoder(w).Encode(map[string]any{"object": "list", "model": "m", "data": data}))
	}))
	t.Cleanup(f.server.Close)
	return f
}

func enableSemanticSearch(ctx context.Context, t *testing.T, ts *TestService, endpoint string) {
	_, err := ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
		Key: storepb.InstanceSettingKey_AI,
		Value: &storepb.InstanceSetting_AiSetting{AiSetting: &storepb.InstanceAISetting{
			Providers: []*storepb.AIProviderConfig{{
				Id: "embedder", Title: "Embedder", Type: storepb.AIProviderType_OPENAI_COMPATIBLE, Endpoint: endpoint + "/v1",
			}},
			Embedding: &storepb.EmbeddingConfig{ProviderId: "embedder", Model: "letters"},
		}},
	})
	require.NoError(t, err)
}

// runIndexer runs the indexer until the test ends and waits until every memo is
// indexed. adminCtx carries an administrator, who may read the index status.
func runIndexer(adminCtx context.Context, t *testing.T, ts *TestService) {
	runCtx, cancel := context.WithCancel(adminCtx)
	done := make(chan struct{})
	go func() {
		ts.Service.MemoEmbedding.Run(runCtx)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	ts.Service.MemoEmbedding.NotifySettingChanged()
	require.Eventually(t, func() bool {
		indexStatus, err := ts.Service.GetEmbeddingIndexStatus(adminCtx, &apipb.GetEmbeddingIndexStatusRequest{})
		return err == nil && indexStatus.MemoCount > 0 && indexStatus.IndexedCount == indexStatus.MemoCount
	}, 10*time.Second, 20*time.Millisecond)
}

func memoContents(memos []*apipb.Memo) []string {
	contents := []string{}
	for _, memo := range memos {
		contents = append(contents, memo.Content)
	}
	return contents
}

func TestSemanticSearchMemos(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	embedder := newFakeEmbedder(t)

	admin, err := ts.CreateHostUser(ctx, "admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	alice, err := ts.CreateRegularUser(ctx, "alice")
	require.NoError(t, err)
	aliceCtx := ts.CreateUserContext(ctx, alice.ID)
	bob, err := ts.CreateRegularUser(ctx, "bob")
	require.NoError(t, err)
	bobCtx := ts.CreateUserContext(ctx, bob.ID)

	search := func(ctx context.Context, request *apipb.SemanticSearchMemosRequest) (*apipb.SemanticSearchMemosResponse, error) {
		return ts.Service.SemanticSearchMemos(ctx, request)
	}

	t.Run("refuses before it is configured", func(t *testing.T) {
		_, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto"})
		require.Equal(t, codes.FailedPrecondition, status.Code(err))
	})

	enableSemanticSearch(ctx, t, ts, embedder.server.URL)
	create := func(ctx context.Context, content string, visibility apipb.Visibility) *apipb.Memo {
		memo, err := ts.Service.CreateMemo(ctx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{Content: content, Visibility: visibility}})
		require.NoError(t, err)
		return memo
	}
	create(aliceCtx, "kyoto kyoto kyoto", apipb.Visibility_PRIVATE)
	create(aliceCtx, "kyoto temples", apipb.Visibility_PUBLIC)
	create(aliceCtx, "zzz hhh", apipb.Visibility_PRIVATE)
	create(bobCtx, "kyoto kyoto from bob", apipb.Visibility_PRIVATE)
	create(bobCtx, "kyoto kyoto bob public", apipb.Visibility_PUBLIC)
	archived := create(aliceCtx, "kyoto archived", apipb.Visibility_PRIVATE)
	_, err = ts.Service.UpdateMemo(aliceCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: archived.Name, State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.NoError(t, err)
	runIndexer(adminCtx, t, ts)

	t.Run("ranks what the caller can read, closest first", func(t *testing.T) {
		resp, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto"})
		require.NoError(t, err)
		require.Equal(t, []string{"kyoto kyoto kyoto", "kyoto kyoto bob public", "kyoto temples"}, memoContents(resp.Memos),
			"bob's private memo, the archived memo and the unrelated memo are left out")
		require.Empty(t, resp.NextPageToken)
	})

	t.Run("pages", func(t *testing.T) {
		first, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", PageSize: 2})
		require.NoError(t, err)
		require.Len(t, first.Memos, 2)
		require.NotEmpty(t, first.NextPageToken)
		second, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", PageToken: first.NextPageToken})
		require.NoError(t, err)
		require.Equal(t, []string{"kyoto temples"}, memoContents(second.Memos))
		require.Empty(t, second.NextPageToken)
	})

	t.Run("the summary view keeps the ranking and leaves the content out", func(t *testing.T) {
		resp, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", View: apipb.MemoResponseView_MEMO_RESPONSE_VIEW_SUMMARY})
		require.NoError(t, err)
		snippets := []string{}
		for _, memo := range resp.Memos {
			require.Empty(t, memo.Content)
			snippets = append(snippets, memo.Snippet)
		}
		require.Equal(t, []string{"kyoto kyoto kyoto", "kyoto kyoto bob public", "kyoto temples"}, snippets)
	})

	t.Run("filters and states narrow the memos searched", func(t *testing.T) {
		resp, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", Filter: `visibility == "PUBLIC"`})
		require.NoError(t, err)
		require.Equal(t, []string{"kyoto kyoto bob public", "kyoto temples"}, memoContents(resp.Memos))
		resp, err = search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", State: apipb.State_ARCHIVED})
		require.NoError(t, err)
		require.Equal(t, []string{"kyoto archived"}, memoContents(resp.Memos))
		resp, err = search(bobCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", State: apipb.State_ARCHIVED})
		require.NoError(t, err)
		require.Empty(t, resp.Memos, "archived memos are only their creator's")
	})

	t.Run("an edit is found by its new meaning", func(t *testing.T) {
		zzz, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "zzz hhh"})
		require.NoError(t, err)
		require.Len(t, zzz.Memos, 1)
		_, err = ts.Service.UpdateMemo(aliceCtx, &apipb.UpdateMemoRequest{
			Memo:       &apipb.Memo{Name: zzz.Memos[0].Name, Content: "kyoto again"},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
		})
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			resp, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "zzz hhh"})
			return err == nil && len(resp.Memos) == 0
		}, 10*time.Second, 20*time.Millisecond)
		resp, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto again"})
		require.NoError(t, err)
		require.Contains(t, memoContents(resp.Memos), "kyoto again")
	})

	t.Run("validates the request", func(t *testing.T) {
		_, err := search(ctx, &apipb.SemanticSearchMemosRequest{Query: "kyoto"})
		require.Equal(t, codes.Unauthenticated, status.Code(err))
		_, err = search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "  "})
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		_, err = search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: strings.Repeat("字", 1025)})
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		_, err = search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto", Filter: "nonsense =="})
		require.Error(t, err)
	})

	t.Run("reports a provider failure", func(t *testing.T) {
		embedder.failed = true
		defer func() { embedder.failed = false }()
		_, err := search(aliceCtx, &apipb.SemanticSearchMemosRequest{Query: "a query not asked before"})
		require.Equal(t, codes.Unavailable, status.Code(err))
		var reason string
		for _, detail := range status.Convert(err).Details() {
			if info, ok := detail.(*errdetails.ErrorInfo); ok {
				reason = info.Reason
			}
		}
		require.Equal(t, "AI_PROVIDER_ERROR", reason)
	})

	t.Run("charges the per-user budget only for a provider call", func(t *testing.T) {
		limiter := ratelimit.NewMemoryLimiter(ratelimit.Policy{ratelimit.ScopeSemanticSearchUser: {Limit: 1, Window: time.Hour}})
		ts.Service.RateLimiter = limiter
		defer func() { ts.Service.RateLimiter = nil }()
		_, err := search(bobCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto ryokan"})
		require.NoError(t, err)
		// The same query again, like the next page or a refresh, is served from memory.
		_, err = search(bobCtx, &apipb.SemanticSearchMemosRequest{Query: "kyoto ryokan"})
		require.NoError(t, err)
		_, err = search(bobCtx, &apipb.SemanticSearchMemosRequest{Query: "sourdough"})
		require.Equal(t, codes.ResourceExhausted, status.Code(err))
	})

	t.Run("index status is for administrators", func(t *testing.T) {
		_, err := ts.Service.GetEmbeddingIndexStatus(aliceCtx, &apipb.GetEmbeddingIndexStatusRequest{})
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		indexStatus, err := ts.Service.GetEmbeddingIndexStatus(adminCtx, &apipb.GetEmbeddingIndexStatusRequest{})
		require.NoError(t, err)
		require.Equal(t, int32(6), indexStatus.MemoCount)
	})

	t.Run("the instance profile offers it", func(t *testing.T) {
		profile, err := ts.Service.GetInstanceProfile(aliceCtx, &apipb.GetInstanceProfileRequest{})
		require.NoError(t, err)
		require.True(t, profile.GetAiFeatures().GetSemanticSearch())
	})
}

func TestSemanticSearchMemosNegatedSpaceFilter(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	embedder := newFakeEmbedder(t)

	admin, err := ts.CreateHostUser(ctx, "admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	alice, err := ts.CreateRegularUser(ctx, "negation-search-alice")
	require.NoError(t, err)
	aliceCtx := ts.CreateUserContext(ctx, alice.ID)
	enableSemanticSearch(ctx, t, ts, embedder.server.URL)

	targetSpace, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "negation-search-target", Title: "Target"}, alice.ID)
	require.NoError(t, err)
	otherSpace, err := ts.Store.CreateSpace(ctx, &store.Space{UID: "negation-search-other", Title: "Other"}, alice.ID)
	require.NoError(t, err)
	targetName := "spaces/" + targetSpace.UID
	otherName := "spaces/" + otherSpace.UID

	for _, fixture := range []struct {
		content    string
		visibility apipb.Visibility
		space      *string
	}{
		{content: "kyoto", visibility: apipb.Visibility_SPACE, space: &targetName},
		{content: "kyoto other", visibility: apipb.Visibility_SPACE, space: &otherName},
		{content: "kyoto ordinary", visibility: apipb.Visibility_PRIVATE},
	} {
		_, err := ts.Service.CreateMemo(aliceCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
			Content:    fixture.content,
			Visibility: fixture.visibility,
			Space:      fixture.space,
		}})
		require.NoError(t, err)
	}
	runIndexer(adminCtx, t, ts)

	response, err := ts.Service.SemanticSearchMemos(aliceCtx, &apipb.SemanticSearchMemosRequest{
		Query:    "kyoto",
		Filter:   fmt.Sprintf(`!(space == %q)`, targetName),
		PageSize: 2,
	})
	require.NoError(t, err)
	require.Len(t, response.Memos, 2, "the closest target memo must be excluded before ranking, not only when loading the page")
	require.ElementsMatch(t, []string{"kyoto other", "kyoto ordinary"}, memoContents(response.Memos))
}

// cancelAfterFirstCheck is a context that reports itself canceled from its
// second Err check on, so an import stops after writing its first memo.
type cancelAfterFirstCheck struct {
	context.Context
	checks atomic.Int32
}

func (c *cancelAfterFirstCheck) Err() error {
	if c.checks.Add(1) > 1 {
		return context.Canceled
	}
	return c.Context.Err()
}

func TestImportedReplacementIsReindexedWhenTheImportStops(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	embedder := newFakeEmbedder(t)
	admin, err := ts.CreateHostUser(ctx, "admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	carol, err := ts.CreateRegularUser(ctx, "carol")
	require.NoError(t, err)
	carolCtx := ts.CreateUserContext(ctx, carol.ID)
	enableSemanticSearch(ctx, t, ts, embedder.server.URL)

	// Both archives carry the same update time, so the replacement does not
	// change the memo's timestamp.
	_, err = ts.Service.ImportMemoExport(carolCtx, carol, readArchive(t, buildSingleMemoImportArchive(t, carol.Username, "replaced", "kyoto ryokan", nil)), apipb.ImportMemosRequest_REPLACE)
	require.NoError(t, err)
	uid := "replaced"
	created, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
	require.NoError(t, err)
	archiveSeconds := mustTime(t, "2026-04-01T00:00:00Z").Unix()
	require.NoError(t, ts.Store.UpdateMemo(ctx, &store.UpdateMemo{ID: created.ID, UpdatedTs: &archiveSeconds}))
	runIndexer(adminCtx, t, ts)

	stopping := &cancelAfterFirstCheck{Context: carolCtx}
	_, err = ts.Service.ImportMemoExport(stopping, carol, readArchive(t, buildSingleMemoImportArchive(t, carol.Username, "replaced", "sourdough bread", nil)), apipb.ImportMemosRequest_REPLACE)
	require.ErrorIs(t, err, context.Canceled)
	stored, err := ts.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
	require.NoError(t, err)
	require.Equal(t, "sourdough bread", stored.Content, "the memo was written before the import stopped")
	require.Equal(t, archiveSeconds, stored.UpdatedTs, "the replacement kept the update time")

	// The stored embedding is the one of the new text.
	want := memoembedding.ContentHash(memoembedding.IndexedText("sourdough bread"))
	require.Eventually(t, func() bool {
		rows, err := ts.Store.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{MemoIDList: []int32{created.ID}})
		return err == nil && len(rows) == 1 && rows[0].ContentHash == want
	}, 10*time.Second, 20*time.Millisecond)
}
