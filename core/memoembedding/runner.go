package memoembedding

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/pkg/errors"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/store"
)

const (
	// staleBatchSize is how many memo IDs a pass reads from the stale list at a time.
	staleBatchSize = 256
	// embedBatchSize is how many texts go to the provider in one call.
	embedBatchSize = 32
	// idleInterval is how long the runner waits between passes when nothing wakes it.
	idleInterval = 30 * time.Minute
	// minRetryDelay and maxRetryDelay bound the wait after a provider failure.
	minRetryDelay = time.Minute
	maxRetryDelay = 30 * time.Minute
	// queryCacheTTL and queryCacheSize bound the embeddings of recent queries,
	// kept so paging or repeating a search does not call the provider again.
	queryCacheTTL  = 10 * time.Minute
	queryCacheSize = 256
)

// embedFunc is the provider call, replaced in tests.
type embedFunc func(ctx context.Context, provider ai.ProviderConfig, model string, texts []string, purpose ai.EmbeddingPurpose) ([][]float32, error)

// Status is the progress of the index.
type Status struct {
	// MemoCount counts every memo, comments and archived memos included.
	MemoCount int64
	// IndexedCount counts the memos indexed with the current model and text.
	// Zero when the capability is off.
	IndexedCount int64
	// LastFailure is the indexer's last failed provider call, or nil when the
	// last call succeeded or none failed since the server started.
	LastFailure     *ai.Failure
	LastFailureTime time.Time
}

// Runner keeps the memo_embedding table in step with the memo table, and
// ranks memos for semantic search.
type Runner struct {
	store *store.Store
	embed embedFunc
	index index

	wake chan struct{}

	mu sync.Mutex
	// pending holds memos named by save triggers. They are checked even when
	// their update time did not change.
	pending map[int32]struct{}
	// retryAt is when the runner may call the provider again after a failure.
	retryAt    time.Time
	retryDelay time.Duration
	// cleared records that the table was emptied while the capability is off.
	cleared         bool
	lastFailure     *ai.Failure
	lastFailureTime time.Time
	queries         map[string]cachedQuery
}

type cachedQuery struct {
	vector  []float32
	expires time.Time
}

// NewRunner returns a Runner over the store.
func NewRunner(st *store.Store) *Runner {
	return &Runner{
		store:   st,
		embed:   ai.Embed,
		wake:    make(chan struct{}, 1),
		pending: map[int32]struct{}{},
		queries: map[string]cachedQuery{},
	}
}

// NotifyMemos asks the runner to check memos whose content may have changed.
// It never blocks, and a nil Runner ignores it.
func (r *Runner) NotifyMemos(memoIDs ...int32) {
	if r == nil {
		return
	}
	r.mu.Lock()
	for _, memoID := range memoIDs {
		r.pending[memoID] = struct{}{}
	}
	r.mu.Unlock()
	r.signal()
}

// NotifySettingChanged asks the runner to read the AI setting again. A provider
// failure no longer delays the next attempt, since the setting may fix it. A nil
// Runner ignores it.
func (r *Runner) NotifySettingChanged() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.retryAt, r.retryDelay = time.Time{}, 0
	r.mu.Unlock()
	r.signal()
}

func (r *Runner) signal() {
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

// Run makes a pass when it starts, when notified, and on a timer, until ctx is done.
func (r *Runner) Run(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-r.wake:
		case <-timer.C:
		}
		next := r.pass(ctx)
		if ctx.Err() != nil {
			return
		}
		timer.Stop()
		select {
		case <-timer.C:
		default:
		}
		timer.Reset(next)
	}
}

// pass brings the table up to date and returns how long to wait before the next one.
func (r *Runner) pass(ctx context.Context) time.Duration {
	setting, err := r.store.GetInstanceAISetting(ctx)
	if err != nil {
		slog.Error("memo embedding: failed to read the AI setting", slog.String("error", err.Error()))
		return minRetryDelay
	}
	cfg, ok := ConfigFromSetting(setting)
	if !ok {
		return r.turnOff(ctx)
	}

	r.mu.Lock()
	r.cleared = false
	if wait := time.Until(r.retryAt); wait > 0 {
		r.mu.Unlock()
		return wait
	}
	pending := make([]int32, 0, len(r.pending))
	for memoID := range r.pending {
		pending = append(pending, memoID)
	}
	clear(r.pending)
	r.mu.Unlock()
	slices.Sort(pending)

	if err := r.sync(ctx, cfg, pending); err != nil {
		if ctx.Err() != nil {
			return 0
		}
		// Memos named by a trigger may look current by update time, so they are kept for the next pass.
		r.mu.Lock()
		for _, memoID := range pending {
			r.pending[memoID] = struct{}{}
		}
		r.mu.Unlock()
		return r.fail(cfg, err)
	}
	return idleInterval
}

// turnOff empties the table once after the capability is unset.
func (r *Runner) turnOff(ctx context.Context) time.Duration {
	r.mu.Lock()
	clear(r.pending)
	cleared := r.cleared
	r.mu.Unlock()
	if cleared {
		return idleInterval
	}
	if err := r.store.DeleteAllMemoEmbeddings(ctx); err != nil {
		slog.Error("memo embedding: failed to delete embeddings", slog.String("error", err.Error()))
		return minRetryDelay
	}
	r.index.reset()
	r.mu.Lock()
	r.cleared = true
	r.mu.Unlock()
	return idleInterval
}

// sync removes orphans, then indexes the pending memos and every stale memo.
func (r *Runner) sync(ctx context.Context, cfg Config, pending []int32) error {
	orphans, err := r.store.DeleteOrphanMemoEmbeddings(ctx)
	r.index.remove(orphans)
	if err != nil {
		return err
	}

	if err := r.indexMemos(ctx, cfg, pending); err != nil {
		return err
	}
	after := int32(0)
	for {
		stale, err := r.store.ListStaleMemoEmbeddingIDs(ctx, cfg.Identity, after, staleBatchSize)
		if err != nil {
			return err
		}
		if len(stale) == 0 {
			return nil
		}
		if err := r.indexMemos(ctx, cfg, stale); err != nil {
			return err
		}
		after = stale[len(stale)-1]
	}
}

// indexMemos writes the embedding of each memo, calling the provider only for
// text that changed.
func (r *Runner) indexMemos(ctx context.Context, cfg Config, memoIDs []int32) error {
	for start := 0; start < len(memoIDs); start += embedBatchSize {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := r.indexBatch(ctx, cfg, memoIDs[start:min(start+embedBatchSize, len(memoIDs))]); err != nil {
			return err
		}
	}
	return nil
}

type indexItem struct {
	memo *store.Memo
	text string
	hash string
}

func (r *Runner) indexBatch(ctx context.Context, cfg Config, memoIDs []int32) error {
	memos, err := r.store.ListMemos(ctx, &store.FindMemo{IDList: memoIDs})
	if err != nil {
		return err
	}
	rows, err := r.store.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{MemoIDList: memoIDs})
	if err != nil {
		return err
	}
	existing := make(map[int32]*store.MemoEmbedding, len(rows))
	for _, row := range rows {
		existing[row.MemoID] = row
	}

	toEmbed := []indexItem{}
	for _, memo := range memos {
		text := IndexedText(memo.Content)
		hash := ContentHash(text)
		if row := existing[memo.ID]; row != nil && row.Model == cfg.Identity && row.ContentHash == hash {
			// Only the memo's metadata changed: keep the embedding, record the update time.
			if row.MemoUpdatedTs != memo.UpdatedTs {
				row.MemoUpdatedTs = memo.UpdatedTs
				if err := r.store.UpsertMemoEmbedding(ctx, row); err != nil {
					return err
				}
			}
			continue
		}
		if text == "" {
			if err := r.write(ctx, cfg, indexItem{memo, text, hash}, nil); err != nil {
				return err
			}
			continue
		}
		toEmbed = append(toEmbed, indexItem{memo, text, hash})
	}
	return r.embedItems(ctx, cfg, toEmbed)
}

// probeText is sent when the provider refuses memos, to tell a refusal of
// those memos from one of every request.
const probeText = "memo"

// embedItems sends the items' text to the provider in one call. The provider
// can refuse memos by rejecting the call or by answering with an all-zero
// embedding, which cannot be compared. When it does but accepts other text, the
// items are retried one at a time, and an item refused alone is stored with an
// empty embedding, so one bad memo cannot stall the rest; it is tried again when
// its text changes. A provider that refuses everything, such as one given a
// wrong model that answers without an error code, is a provider failure: no
// memo is skipped.
func (r *Runner) embedItems(ctx context.Context, cfg Config, items []indexItem) error {
	if len(items) == 0 {
		return nil
	}
	texts := make([]string, len(items))
	for i, item := range items {
		texts[i] = item.text
	}
	vectors, err := r.embed(ctx, cfg.Provider, cfg.Model, texts, ai.EmbeddingDocument)
	if err != nil && !isRejection(ctx, err) {
		return providerError{err}
	}
	var normalized [][]float32
	if err == nil {
		normalized = make([][]float32, len(vectors))
		for i, vector := range vectors {
			normalized[i] = normalize(vector)
		}
		if !slices.ContainsFunc(normalized, func(vector []float32) bool { return vector == nil }) {
			r.succeeded()
			for i, item := range items {
				if err := r.write(ctx, cfg, item, normalized[i]); err != nil {
					return err
				}
			}
			return nil
		}
		err = errors.Wrap(ai.ErrUnusableResponse, "embedding is zero")
	}
	if !r.acceptsProbe(ctx, cfg) {
		return providerError{err}
	}
	for i, item := range items {
		var vector []float32
		switch {
		case normalized != nil:
			vector = normalized[i]
		case len(items) > 1:
			vectors, err := r.embed(ctx, cfg.Provider, cfg.Model, []string{item.text}, ai.EmbeddingDocument)
			if err != nil && !isRejection(ctx, err) {
				return providerError{err}
			}
			if err == nil {
				vector = normalize(vectors[0])
			}
		}
		if vector == nil {
			slog.Warn("memo embedding: the provider refused a memo; it is skipped until its text changes",
				slog.Int("memoID", int(item.memo.ID)))
		}
		if err := r.write(ctx, cfg, item, vector); err != nil {
			return err
		}
	}
	r.succeeded()
	return nil
}

// acceptsProbe reports whether the provider embeds a plain text.
func (r *Runner) acceptsProbe(ctx context.Context, cfg Config) bool {
	vectors, err := r.embed(ctx, cfg.Provider, cfg.Model, []string{probeText}, ai.EmbeddingDocument)
	return err == nil && normalize(vectors[0]) != nil
}

// isRejection reports whether a failed provider call was refused for its input.
func isRejection(ctx context.Context, err error) bool {
	return ctx.Err() == nil && ai.ClassifyFailure(err).Kind == ai.FailureRejected
}

// write stores an item's embedding, empty when vector is nil, and updates the index.
func (r *Runner) write(ctx context.Context, cfg Config, item indexItem, vector []float32) error {
	if err := r.store.UpsertMemoEmbedding(ctx, &store.MemoEmbedding{
		MemoID:        item.memo.ID,
		Model:         cfg.Identity,
		ContentHash:   item.hash,
		Embedding:     encode(vector),
		MemoUpdatedTs: item.memo.UpdatedTs,
	}); err != nil {
		return err
	}
	r.index.put(cfg.Identity, item.memo.ID, vector)
	return nil
}

// providerError marks a failed provider call, which delays the next pass.
type providerError struct{ err error }

func (e providerError) Error() string { return e.err.Error() }
func (e providerError) Unwrap() error { return e.err }

// fail records a failed pass and returns the wait before the next one.
func (r *Runner) fail(cfg Config, err error) time.Duration {
	var providerErr providerError
	if !errors.As(err, &providerErr) {
		slog.Error("memo embedding: pass failed", slog.String("error", err.Error()))
		return minRetryDelay
	}
	failure := ai.ClassifyFailure(providerErr.err)
	slog.Warn("memo embedding: provider call failed",
		slog.String("provider", cfg.Provider.ID), slog.String("model", cfg.Model),
		slog.String("kind", string(failure.Kind)), slog.Int("status", failure.Status), slog.String("code", failure.Code))

	r.mu.Lock()
	defer r.mu.Unlock()
	r.lastFailure, r.lastFailureTime = &failure, time.Now()
	r.retryDelay = min(max(2*r.retryDelay, minRetryDelay), maxRetryDelay)
	r.retryAt = time.Now().Add(r.retryDelay)
	return r.retryDelay
}

func (r *Runner) succeeded() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lastFailure, r.lastFailureTime = nil, time.Time{}
	r.retryAt, r.retryDelay = time.Time{}, 0
}

// CachedQuery returns the embedding of a search query embedded in the last few
// minutes, without calling the provider.
func (r *Runner) CachedQuery(cfg Config, query string) ([]float32, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	cached, ok := r.queries[queryKey(cfg, query)]
	if !ok || !time.Now().Before(cached.expires) {
		return nil, false
	}
	return cached.vector, true
}

func queryKey(cfg Config, query string) string {
	return cfg.Identity + "\n" + query
}

// EmbedQuery returns the embedding of a search query. Recent queries are
// served from memory. The error of a failed provider call is returned as is.
func (r *Runner) EmbedQuery(ctx context.Context, cfg Config, query string) ([]float32, error) {
	if vector, ok := r.CachedQuery(cfg, query); ok {
		return vector, nil
	}
	key := queryKey(cfg, query)
	now := time.Now()

	vectors, err := r.embed(ctx, cfg.Provider, cfg.Model, []string{query}, ai.EmbeddingQuery)
	if err != nil {
		return nil, err
	}
	vector := normalize(vectors[0])
	if vector == nil {
		return nil, errors.Wrap(ai.ErrUnusableResponse, "query embedding is zero")
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.queries) >= queryCacheSize {
		for key, entry := range r.queries {
			if !now.Before(entry.expires) {
				delete(r.queries, key)
			}
		}
		if len(r.queries) >= queryCacheSize {
			clear(r.queries)
		}
	}
	r.queries[key] = cachedQuery{vector: vector, expires: now.Add(queryCacheTTL)}
	return vector, nil
}

// Rank returns the candidates at least MinScore close to the query embedding,
// closest first. A memo not indexed yet is left out.
func (r *Runner) Rank(ctx context.Context, cfg Config, query []float32, candidates []int32) ([]int32, error) {
	if err := r.index.ensure(ctx, r.store, cfg.Identity); err != nil {
		return nil, err
	}
	return r.index.rank(cfg.Identity, query, candidates, MinScore), nil
}

// Status reports the progress of the index for the capability cfg, or for
// none when ok is false.
func (r *Runner) Status(ctx context.Context, cfg Config) (*Status, error) {
	// An unset config has an empty identity, which no stored row has, so only the
	// memos are counted.
	stats, err := r.store.GetMemoEmbeddingStats(ctx, cfg.Identity)
	if err != nil {
		return nil, err
	}
	status := &Status{MemoCount: stats.MemoCount, IndexedCount: stats.IndexedCount}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.lastFailure != nil {
		failure := *r.lastFailure
		status.LastFailure, status.LastFailureTime = &failure, r.lastFailureTime
	}
	return status, nil
}
