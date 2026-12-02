package memoembedding

import (
	"cmp"
	"context"
	"slices"
	"sync"

	"github.com/pkg/errors"

	"github.com/usememos/memos/store"
)

// loadPageSize is how many rows a load reads at a time.
const loadPageSize = 1000

// index is the in-process copy of the stored embeddings of one model. It is
// loaded on the first ranking that needs it and kept current by the Runner as
// it writes and deletes rows.
type index struct {
	mu sync.RWMutex
	// identity is the model the vectors belong to; empty while nothing is loaded.
	identity string
	vectors  map[int32][]float32
}

// ensure loads the vectors of identity unless they are loaded already. The
// load holds the write lock, so a put made while it reads waits and then
// applies on top.
func (x *index) ensure(ctx context.Context, st *store.Store, identity string) error {
	x.mu.RLock()
	loaded := x.identity == identity
	x.mu.RUnlock()
	if loaded {
		return nil
	}

	x.mu.Lock()
	defer x.mu.Unlock()
	if x.identity == identity {
		return nil
	}
	vectors := map[int32][]float32{}
	after, limit := int32(0), loadPageSize
	for {
		rows, err := st.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{Model: &identity, AfterMemoID: &after, Limit: &limit})
		if err != nil {
			return errors.Wrap(err, "failed to load memo embeddings")
		}
		for _, row := range rows {
			if vector, ok := decode(row.Embedding); ok {
				vectors[row.MemoID] = vector
			}
		}
		if len(rows) < limit {
			break
		}
		after = rows[len(rows)-1].MemoID
	}
	x.identity, x.vectors = identity, vectors
	return nil
}

// put records a memo's vector, or forgets the memo when vector is nil. It does
// nothing unless the vectors of identity are loaded; a later load reads the row.
func (x *index) put(identity string, memoID int32, vector []float32) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.identity != identity {
		return
	}
	if vector == nil {
		delete(x.vectors, memoID)
		return
	}
	x.vectors[memoID] = vector
}

// remove forgets memos.
func (x *index) remove(memoIDs []int32) {
	x.mu.Lock()
	defer x.mu.Unlock()
	for _, memoID := range memoIDs {
		delete(x.vectors, memoID)
	}
}

// reset forgets everything.
func (x *index) reset() {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.identity, x.vectors = "", nil
}

// rank returns the candidates whose vector is at least minScore close to
// query, closest first; equal scores put the newer memo, the higher ID, first.
// A candidate without a vector of the query's length is left out, and so is
// everything when the vectors of identity are not loaded.
func (x *index) rank(identity string, query []float32, candidates []int32, minScore float32) []int32 {
	type scored struct {
		memoID int32
		score  float32
	}
	x.mu.RLock()
	defer x.mu.RUnlock()
	if x.identity != identity {
		return []int32{}
	}
	matches := []scored{}
	for _, memoID := range candidates {
		vector, ok := x.vectors[memoID]
		if !ok || len(vector) != len(query) {
			continue
		}
		if score := dot(vector, query); score >= minScore {
			matches = append(matches, scored{memoID, score})
		}
	}
	slices.SortFunc(matches, func(a, b scored) int {
		if c := cmp.Compare(b.score, a.score); c != 0 {
			return c
		}
		return cmp.Compare(b.memoID, a.memoID)
	})
	ranked := make([]int32, len(matches))
	for i, match := range matches {
		ranked[i] = match.memoID
	}
	return ranked
}
