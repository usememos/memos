package store

import (
	"context"

	"github.com/pkg/errors"
)

// MemoEmbedding is the stored embedding of one memo's text, which semantic
// search compares with a query. It is derived data: it can be dropped and
// rebuilt from the memo table at any time.
type MemoEmbedding struct {
	MemoID int32
	// Model identifies what produced Embedding, so embeddings from different
	// models are never compared.
	Model string
	// ContentHash fingerprints the text that was embedded.
	ContentHash string
	// Embedding holds the values as little-endian float32. It is empty, never
	// nil, when the memo has nothing to index.
	Embedding []byte
	// MemoUpdatedTs is the memo's updated_ts when the embedding was made.
	MemoUpdatedTs int64
}

// FindMemoEmbedding selects stored memo embeddings, in ascending memo ID order.
type FindMemoEmbedding struct {
	Model      *string
	MemoIDList []int32
	// AfterMemoID and Limit page through the rows.
	AfterMemoID *int32
	Limit       *int
}

// MemoEmbeddingStats counts memos and the ones whose embedding is current.
type MemoEmbeddingStats struct {
	// MemoCount counts every memo, comments and archived memos included.
	MemoCount int64
	// IndexedCount counts the memos with an embedding made by the model since
	// the memo last changed, including memos with nothing to index.
	IndexedCount int64
}

// UpsertMemoEmbedding writes a memo's embedding, replacing the one it had.
func (s *Store) UpsertMemoEmbedding(ctx context.Context, upsert *MemoEmbedding) error {
	if upsert == nil || upsert.MemoID == 0 || upsert.Model == "" {
		return errors.New("memo embedding needs a memo ID and a model")
	}
	if upsert.Embedding == nil {
		upsert.Embedding = []byte{}
	}
	return s.driver.UpsertMemoEmbedding(ctx, upsert)
}

// ListMemoEmbeddings lists stored memo embeddings in ascending memo ID order.
func (s *Store) ListMemoEmbeddings(ctx context.Context, find *FindMemoEmbedding) ([]*MemoEmbedding, error) {
	if find == nil {
		find = &FindMemoEmbedding{}
	}
	return s.driver.ListMemoEmbeddings(ctx, find)
}

// ListStaleMemoEmbeddingIDs lists, in ascending order and after afterMemoID,
// up to limit IDs of memos whose embedding is missing, was made by another
// model, or was made before the memo last changed.
func (s *Store) ListStaleMemoEmbeddingIDs(ctx context.Context, model string, afterMemoID int32, limit int) ([]int32, error) {
	return s.driver.ListStaleMemoEmbeddingIDs(ctx, model, afterMemoID, limit)
}

// DeleteOrphanMemoEmbeddings deletes the embeddings of memos that no longer
// exist and returns their memo IDs. On error it returns the IDs it had already
// deleted.
func (s *Store) DeleteOrphanMemoEmbeddings(ctx context.Context) ([]int32, error) {
	return s.driver.DeleteOrphanMemoEmbeddings(ctx)
}

// DeleteAllMemoEmbeddings deletes every stored memo embedding.
func (s *Store) DeleteAllMemoEmbeddings(ctx context.Context) error {
	return s.driver.DeleteAllMemoEmbeddings(ctx)
}

// GetMemoEmbeddingStats counts memos and the ones whose embedding by model is current.
func (s *Store) GetMemoEmbeddingStats(ctx context.Context, model string) (*MemoEmbeddingStats, error) {
	return s.driver.GetMemoEmbeddingStats(ctx, model)
}
