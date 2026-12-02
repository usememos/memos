package memoembedding

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openai/openai-go/v3"
	"github.com/pkg/errors"
	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

func TestIndexedText(t *testing.T) {
	require.Equal(t, "", IndexedText("  \n "))
	require.Equal(t, "hello", IndexedText("  hello\n"))
	long := strings.Repeat("字", maxTextRunes+10)
	require.Equal(t, maxTextRunes, len([]rune(IndexedText(long))), "cut by characters, not bytes")
	require.Equal(t, ContentHash("a"), ContentHash("a"))
	require.NotEqual(t, ContentHash("a"), ContentHash("b"))
}

func TestEncoding(t *testing.T) {
	vector := normalize([]float32{3, 4})
	require.InDeltaSlice(t, []float32{0.6, 0.8}, vector, 1e-6)
	decoded, ok := decode(encode(vector))
	require.True(t, ok)
	require.Equal(t, vector, decoded)
	require.Nil(t, normalize([]float32{0, 0}), "a zero vector cannot be compared")
	_, ok = decode([]byte{})
	require.False(t, ok, "an empty embedding means nothing to index")
	_, ok = decode([]byte{1, 2, 3})
	require.False(t, ok)
}

func TestConfigFromSetting(t *testing.T) {
	setting := &storepb.InstanceAISetting{
		Providers: []*storepb.AIProviderConfig{{Id: "p", Title: "p", Type: storepb.AIProviderType_OPENAI, ApiKey: "k"}},
		Embedding: &storepb.EmbeddingConfig{ProviderId: "p", Model: "text-embedding-3-small"},
	}
	cfg, ok := ConfigFromSetting(setting)
	require.True(t, ok)
	require.Equal(t, "https://api.openai.com/v1", cfg.Provider.Endpoint)
	require.Equal(t, "v1|OPENAI|https://api.openai.com/v1|text-embedding-3-small", cfg.Identity)

	setting.Embedding.ProviderId = "missing"
	_, ok = ConfigFromSetting(setting)
	require.False(t, ok)
	_, ok = ConfigFromSetting(&storepb.InstanceAISetting{})
	require.False(t, ok)
}

func TestIndexRank(t *testing.T) {
	x := &index{identity: "m", vectors: map[int32][]float32{
		1: normalize([]float32{1, 0}),
		2: normalize([]float32{1, 1}),
		3: normalize([]float32{0, 1}),
		4: normalize([]float32{1, 1}),
		5: {1, 0, 0},
	}}
	query := normalize([]float32{1, 0.2})
	require.Equal(t, []int32{1, 4, 2}, x.rank("m", query, []int32{1, 2, 3, 4, 5, 6}, 0.5),
		"closest first, the newer memo first on a tie, below the minimum and other lengths left out")
	require.Equal(t, []int32{2}, x.rank("m", query, []int32{2, 3}, 0.5), "only candidates")
	require.Empty(t, x.rank("other", query, []int32{1}, 0), "vectors of another model are never compared")
}

// fakeProvider embeds a text as its letter counts, so texts sharing letters are close.
type fakeProvider struct {
	mu     sync.Mutex
	calls  [][]string
	err    error
	reject map[string]bool
	// zero lists texts answered with an all-zero embedding.
	zero map[string]bool
}

func (f *fakeProvider) embed(_ context.Context, _ ai.ProviderConfig, _ string, texts []string, _ ai.EmbeddingPurpose) ([][]float32, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, texts)
	if f.err != nil {
		return nil, f.err
	}
	vectors := make([][]float32, len(texts))
	for i, text := range texts {
		if f.reject[text] {
			return nil, &openai.Error{StatusCode: 400}
		}
		vector := make([]float32, 26)
		if f.zero[text] {
			vectors[i] = vector
			continue
		}
		for _, r := range strings.ToLower(text) {
			if r >= 'a' && r <= 'z' {
				vector[r-'a']++
			}
		}
		vector[0] += 0.01
		vectors[i] = vector
	}
	return vectors, nil
}

func (f *fakeProvider) embedded() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	texts := []string{}
	for _, call := range f.calls {
		texts = append(texts, call...)
	}
	f.calls = nil
	return texts
}

type runnerTest struct {
	t        *testing.T
	ctx      context.Context
	store    *store.Store
	user     *store.User
	provider *fakeProvider
	runner   *Runner
}

func newRunnerTest(t *testing.T) *runnerTest {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	user, err := st.CreateUser(ctx, &store.User{Username: "embedding", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	provider := &fakeProvider{reject: map[string]bool{}, zero: map[string]bool{}}
	runner := NewRunner(st)
	runner.embed = provider.embed
	rt := &runnerTest{t: t, ctx: ctx, store: st, user: user, provider: provider, runner: runner}
	rt.setModel("model-a")
	return rt
}

func (rt *runnerTest) setModel(model string) {
	setting := &storepb.InstanceAISetting{
		Providers: []*storepb.AIProviderConfig{{Id: "p", Title: "p", Type: storepb.AIProviderType_OPENAI_COMPATIBLE, Endpoint: "http://embedder/v1"}},
	}
	if model != "" {
		setting.Embedding = &storepb.EmbeddingConfig{ProviderId: "p", Model: model}
	}
	_, err := rt.store.UpsertInstanceSetting(rt.ctx, &storepb.InstanceSetting{
		Key: storepb.InstanceSettingKey_AI, Value: &storepb.InstanceSetting_AiSetting{AiSetting: setting},
	})
	require.NoError(rt.t, err)
	rt.runner.NotifySettingChanged()
}

func (rt *runnerTest) config() Config {
	setting, err := rt.store.GetInstanceAISetting(rt.ctx)
	require.NoError(rt.t, err)
	cfg, _ := ConfigFromSetting(setting)
	return cfg
}

func (rt *runnerTest) createMemo(uid, content string) *store.Memo {
	memo, err := rt.store.CreateMemo(rt.ctx, &store.Memo{UID: uid, CreatorID: rt.user.ID, Content: content, Visibility: store.Private})
	require.NoError(rt.t, err)
	return memo
}

func (rt *runnerTest) status() *Status {
	cfg := rt.config()
	status, err := rt.runner.Status(rt.ctx, cfg)
	require.NoError(rt.t, err)
	return status
}

func (rt *runnerTest) search(query string, candidates ...int32) []int32 {
	cfg := rt.config()
	vector, err := rt.runner.EmbedQuery(rt.ctx, cfg, query)
	require.NoError(rt.t, err)
	ranked, err := rt.runner.Rank(rt.ctx, cfg, vector, candidates)
	require.NoError(rt.t, err)
	return ranked
}

func TestRunnerIndexesAndKeepsUp(t *testing.T) {
	rt := newRunnerTest(t)
	trip := rt.createMemo("trip", "kyoto kyoto kyoto")
	dentist := rt.createMemo("dentist", "zzz hhh")
	empty := rt.createMemo("empty", "   ")

	// First catch-up: one call for the memos with text, nothing sent for the empty one.
	require.Equal(t, idleInterval, rt.runner.pass(rt.ctx))
	require.ElementsMatch(t, []string{"kyoto kyoto kyoto", "zzz hhh"}, rt.provider.embedded())
	require.Equal(t, &Status{MemoCount: 3, IndexedCount: 3}, rt.status())
	require.Equal(t, []int32{trip.ID}, rt.search("kyoto", trip.ID, dentist.ID, empty.ID))
	require.Equal(t, []string{"kyoto"}, rt.provider.embedded(), "the query")

	// A pass with nothing stale calls nothing.
	rt.runner.pass(rt.ctx)
	require.Empty(t, rt.provider.embedded())

	// A metadata-only change keeps the embedding.
	pinned, later := true, trip.UpdatedTs+5
	require.NoError(t, rt.store.UpdateMemo(rt.ctx, &store.UpdateMemo{ID: trip.ID, Pinned: &pinned, UpdatedTs: &later}))
	rt.runner.pass(rt.ctx)
	require.Empty(t, rt.provider.embedded())
	require.Equal(t, int64(3), rt.status().IndexedCount)

	// A content change is embedded again and the index follows.
	content, later := "hhh zzz zzz", later+5
	require.NoError(t, rt.store.UpdateMemo(rt.ctx, &store.UpdateMemo{ID: trip.ID, Content: &content, UpdatedTs: &later}))
	rt.runner.pass(rt.ctx)
	require.Equal(t, []string{content}, rt.provider.embedded())
	require.Empty(t, rt.search("kyoto", trip.ID, dentist.ID))

	// An edit that keeps the update time is caught by its save trigger.
	content = "kyoto again"
	require.NoError(t, rt.store.UpdateMemo(rt.ctx, &store.UpdateMemo{ID: dentist.ID, Content: &content, UpdatedTs: &dentist.UpdatedTs}))
	rt.runner.pass(rt.ctx)
	require.Empty(t, rt.provider.embedded(), "without a trigger the row looks current")
	rt.runner.NotifyMemos(dentist.ID)
	rt.runner.pass(rt.ctx)
	require.Equal(t, []string{content}, rt.provider.embedded())

	// A deleted memo's row is swept, and the index forgets it.
	require.NoError(t, rt.store.DeleteMemo(rt.ctx, &store.DeleteMemo{ID: dentist.ID}))
	rt.runner.pass(rt.ctx)
	require.Equal(t, &Status{MemoCount: 2, IndexedCount: 2}, rt.status())
	rt.runner.index.mu.RLock()
	_, kept := rt.runner.index.vectors[dentist.ID]
	rt.runner.index.mu.RUnlock()
	require.False(t, kept)
}

func TestRunnerModelChangeAndTurningOff(t *testing.T) {
	rt := newRunnerTest(t)
	memo := rt.createMemo("memo", "alpha")
	rt.runner.pass(rt.ctx)
	require.Len(t, rt.provider.embedded(), 1)
	require.NotEmpty(t, rt.search("alpha", memo.ID))
	require.Equal(t, []string{"alpha"}, rt.provider.embedded(), "the query")

	rt.setModel("model-b")
	require.Equal(t, int64(0), rt.status().IndexedCount, "rows of the old model are stale")
	rt.runner.pass(rt.ctx)
	require.Len(t, rt.provider.embedded(), 1)
	require.Equal(t, int64(1), rt.status().IndexedCount)
	require.Equal(t, []int32{memo.ID}, rt.search("alpha", memo.ID))

	rt.setModel("")
	rt.runner.pass(rt.ctx)
	rows, err := rt.store.ListMemoEmbeddings(rt.ctx, nil)
	require.NoError(t, err)
	require.Empty(t, rows, "turning the capability off deletes the embeddings")
	require.Equal(t, &Status{MemoCount: 1}, rt.status())
}

func TestRunnerProviderOutage(t *testing.T) {
	rt := newRunnerTest(t)
	memo := rt.createMemo("memo", "alpha")
	rt.provider.err = errors.New("connection reset")

	require.Equal(t, minRetryDelay, rt.runner.pass(rt.ctx))
	require.Len(t, rt.provider.embedded(), 1)
	status := rt.status()
	require.Equal(t, int64(0), status.IndexedCount)
	require.NotNil(t, status.LastFailure)
	require.False(t, status.LastFailureTime.IsZero())

	// Until the delay passes, a save does not reach the provider again.
	rt.runner.NotifyMemos(memo.ID)
	require.Greater(t, rt.runner.pass(rt.ctx), time.Duration(0))
	require.Empty(t, rt.provider.embedded())

	// A setting change may fix the cause, so it ends the wait.
	rt.provider.err = nil
	rt.runner.NotifySettingChanged()
	require.Equal(t, idleInterval, rt.runner.pass(rt.ctx))
	require.Len(t, rt.provider.embedded(), 1)
	status = rt.status()
	require.Equal(t, int64(1), status.IndexedCount)
	require.Nil(t, status.LastFailure)
}

func TestRunnerSkipsAMemoTheProviderRejects(t *testing.T) {
	rt := newRunnerTest(t)
	good := rt.createMemo("good", "alpha")
	bad := rt.createMemo("bad", "poison")
	rt.provider.reject["poison"] = true

	require.Equal(t, idleInterval, rt.runner.pass(rt.ctx))
	require.ElementsMatch(t, []string{"alpha", "poison", probeText, "alpha", "poison"}, rt.provider.embedded(), "the batch, a probe, then one at a time")
	require.Equal(t, int64(2), rt.status().IndexedCount)
	require.Equal(t, []int32{good.ID}, rt.search("alpha", good.ID, bad.ID))
	require.Equal(t, []string{"alpha"}, rt.provider.embedded(), "the query")

	// It is not sent again until its text changes.
	rt.runner.pass(rt.ctx)
	require.Empty(t, rt.provider.embedded())
	content, later := "fixed", bad.UpdatedTs+5
	require.NoError(t, rt.store.UpdateMemo(rt.ctx, &store.UpdateMemo{ID: bad.ID, Content: &content, UpdatedTs: &later}))
	rt.runner.pass(rt.ctx)
	require.Equal(t, []string{"fixed"}, rt.provider.embedded())
}

func TestRunnerSkipsAMemoWithAZeroEmbedding(t *testing.T) {
	rt := newRunnerTest(t)
	good := rt.createMemo("good", "alpha")
	void := rt.createMemo("void", "void")
	later := rt.createMemo("later", "alpha beta")
	rt.provider.zero["void"] = true

	require.Equal(t, idleInterval, rt.runner.pass(rt.ctx), "not a provider failure")
	require.ElementsMatch(t, []string{"alpha", "void", "alpha beta", probeText}, rt.provider.embedded(), "the batch, then a probe")
	require.Equal(t, int64(3), rt.status().IndexedCount, "the other memos are indexed")
	require.ElementsMatch(t, []int32{good.ID, later.ID}, rt.search("alpha", good.ID, void.ID, later.ID))
}

func TestRunnerSkipsNothingWhenTheProviderRejectsEverything(t *testing.T) {
	rt := newRunnerTest(t)
	rt.createMemo("one", "alpha")
	rt.createMemo("two", "beta")
	// A wrong model on a provider that answers 400 without an error code.
	rt.provider.reject["alpha"], rt.provider.reject["beta"], rt.provider.reject[probeText] = true, true, true

	require.Equal(t, minRetryDelay, rt.runner.pass(rt.ctx), "a provider failure, retried later")
	require.ElementsMatch(t, []string{"alpha", "beta", probeText}, rt.provider.embedded(), "the batch, then the probe")
	require.Equal(t, int64(0), rt.status().IndexedCount, "no memo is stored as skipped")

	// Once the provider accepts requests, every memo is indexed.
	rt.provider.reject = map[string]bool{}
	rt.runner.NotifySettingChanged()
	rt.runner.pass(rt.ctx)
	require.Equal(t, int64(2), rt.status().IndexedCount)
}

func TestEmbedQueryIsCached(t *testing.T) {
	rt := newRunnerTest(t)
	cfg := rt.config()
	first, err := rt.runner.EmbedQuery(rt.ctx, cfg, "alpha")
	require.NoError(t, err)
	second, err := rt.runner.EmbedQuery(rt.ctx, cfg, "alpha")
	require.NoError(t, err)
	require.Equal(t, first, second)
	require.Len(t, rt.provider.embedded(), 1)
}

func TestRunStopsWithItsContext(t *testing.T) {
	rt := newRunnerTest(t)
	ctx, cancel := context.WithCancel(rt.ctx)
	done := make(chan struct{})
	go func() {
		rt.runner.Run(ctx)
		close(done)
	}()
	rt.createMemo("memo", "alpha")
	rt.runner.NotifyMemos()
	require.Eventually(t, func() bool { return rt.status().IndexedCount == 1 }, 5*time.Second, 10*time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not stop")
	}
}
