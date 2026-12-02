package test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/store"
)

func TestMemoEmbeddingStore(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()
	user, err := createTestingHostUser(ctx, ts)
	require.NoError(t, err)

	memos := []*store.Memo{}
	for i := range 3 {
		memo, err := ts.CreateMemo(ctx, &store.Memo{
			UID: fmt.Sprintf("embedding-%d", i), CreatorID: user.ID, Content: "content", Visibility: store.Private,
		})
		require.NoError(t, err)
		memos = append(memos, memo)
	}
	ids := []int32{memos[0].ID, memos[1].ID, memos[2].ID}

	stale, err := ts.ListStaleMemoEmbeddingIDs(ctx, "model-a", 0, 10)
	require.NoError(t, err)
	require.Equal(t, ids, stale, "a memo without an embedding is stale")

	vector := []byte{0, 0, 128, 63}
	require.NoError(t, ts.UpsertMemoEmbedding(ctx, &store.MemoEmbedding{
		MemoID: memos[0].ID, Model: "model-a", ContentHash: "h0", Embedding: vector, MemoUpdatedTs: memos[0].UpdatedTs,
	}))
	// A memo with nothing to index is stored with an empty embedding.
	require.NoError(t, ts.UpsertMemoEmbedding(ctx, &store.MemoEmbedding{
		MemoID: memos[1].ID, Model: "model-a", ContentHash: "h1", MemoUpdatedTs: memos[1].UpdatedTs,
	}))
	// An embedding made before the memo's last update is stale.
	require.NoError(t, ts.UpsertMemoEmbedding(ctx, &store.MemoEmbedding{
		MemoID: memos[2].ID, Model: "model-a", ContentHash: "h2", Embedding: vector, MemoUpdatedTs: memos[2].UpdatedTs - 1,
	}))

	stale, err = ts.ListStaleMemoEmbeddingIDs(ctx, "model-a", 0, 10)
	require.NoError(t, err)
	require.Equal(t, []int32{memos[2].ID}, stale)
	stale, err = ts.ListStaleMemoEmbeddingIDs(ctx, "model-b", memos[0].ID, 1)
	require.NoError(t, err)
	require.Equal(t, []int32{memos[1].ID}, stale, "another model makes every row stale; the cursor and limit page")

	stats, err := ts.GetMemoEmbeddingStats(ctx, "model-a")
	require.NoError(t, err)
	require.Equal(t, &store.MemoEmbeddingStats{MemoCount: 3, IndexedCount: 2}, stats)

	model := "model-a"
	listed, err := ts.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{Model: &model, MemoIDList: []int32{memos[0].ID, memos[1].ID}})
	require.NoError(t, err)
	require.Len(t, listed, 2)
	require.Equal(t, vector, listed[0].Embedding)
	require.Equal(t, "h0", listed[0].ContentHash)
	require.NotNil(t, listed[1].Embedding)
	require.Empty(t, listed[1].Embedding)

	limit := 1
	listed, err = ts.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{AfterMemoID: &memos[0].ID, Limit: &limit})
	require.NoError(t, err)
	require.Len(t, listed, 1)
	require.Equal(t, memos[1].ID, listed[0].MemoID)
	listed, err = ts.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{MemoIDList: []int32{}})
	require.NoError(t, err)
	require.Empty(t, listed)

	// Re-indexing replaces the row.
	require.NoError(t, ts.UpsertMemoEmbedding(ctx, &store.MemoEmbedding{
		MemoID: memos[2].ID, Model: "model-a", ContentHash: "h2b", Embedding: vector, MemoUpdatedTs: memos[2].UpdatedTs,
	}))
	listed, err = ts.ListMemoEmbeddings(ctx, &store.FindMemoEmbedding{MemoIDList: []int32{memos[2].ID}})
	require.NoError(t, err)
	require.Len(t, listed, 1)
	require.Equal(t, "h2b", listed[0].ContentHash)

	require.NoError(t, ts.DeleteMemo(ctx, &store.DeleteMemo{ID: memos[0].ID}))
	orphans, err := ts.DeleteOrphanMemoEmbeddings(ctx)
	require.NoError(t, err)
	require.Equal(t, []int32{memos[0].ID}, orphans)
	orphans, err = ts.DeleteOrphanMemoEmbeddings(ctx)
	require.NoError(t, err)
	require.Empty(t, orphans)

	require.NoError(t, ts.DeleteAllMemoEmbeddings(ctx))
	listed, err = ts.ListMemoEmbeddings(ctx, nil)
	require.NoError(t, err)
	require.Empty(t, listed)
}
