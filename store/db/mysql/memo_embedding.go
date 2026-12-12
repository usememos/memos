package mysql

import (
	"context"
	"strings"

	"github.com/pkg/errors"

	"github.com/usememos/memos/store"
)

func (d *DB) UpsertMemoEmbedding(ctx context.Context, upsert *store.MemoEmbedding) error {
	stmt := "INSERT INTO `memo_embedding` (`memo_id`, `model`, `content_hash`, `embedding`, `memo_updated_ts`) VALUES (?, ?, ?, ?, ?) " +
		"ON DUPLICATE KEY UPDATE `model` = ?, `content_hash` = ?, `embedding` = ?, `memo_updated_ts` = ?"
	if _, err := d.db.ExecContext(ctx, stmt, upsert.MemoID, upsert.Model, upsert.ContentHash, upsert.Embedding, upsert.MemoUpdatedTs,
		upsert.Model, upsert.ContentHash, upsert.Embedding, upsert.MemoUpdatedTs); err != nil {
		return errors.Wrap(err, "failed to upsert memo embedding")
	}
	return nil
}

func (d *DB) ListMemoEmbeddings(ctx context.Context, find *store.FindMemoEmbedding) ([]*store.MemoEmbedding, error) {
	where, args := []string{"1 = 1"}, []any{}
	if find.Model != nil {
		args = append(args, *find.Model)
		where = append(where, "model = ?")
	}
	if find.MemoIDList != nil {
		if len(find.MemoIDList) == 0 {
			return []*store.MemoEmbedding{}, nil
		}
		list := make([]string, 0, len(find.MemoIDList))
		for _, id := range find.MemoIDList {
			args = append(args, id)
			list = append(list, "?")
		}
		where = append(where, "memo_id IN ("+strings.Join(list, ", ")+")")
	}
	if find.AfterMemoID != nil {
		args = append(args, *find.AfterMemoID)
		where = append(where, "memo_id > ?")
	}
	query := "SELECT memo_id, model, content_hash, embedding, memo_updated_ts FROM memo_embedding WHERE " +
		strings.Join(where, " AND ") + " ORDER BY memo_id"
	if find.Limit != nil {
		args = append(args, *find.Limit)
		query += " LIMIT ?"
	}
	rows, err := d.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Wrap(err, "failed to list memo embeddings")
	}
	defer rows.Close()

	list := []*store.MemoEmbedding{}
	for rows.Next() {
		embedding := &store.MemoEmbedding{}
		if err := rows.Scan(&embedding.MemoID, &embedding.Model, &embedding.ContentHash, &embedding.Embedding, &embedding.MemoUpdatedTs); err != nil {
			return nil, errors.Wrap(err, "failed to scan memo embedding")
		}
		if embedding.Embedding == nil {
			embedding.Embedding = []byte{}
		}
		list = append(list, embedding)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, "failed to list memo embeddings")
	}
	return list, nil
}

func (d *DB) ListStaleMemoEmbeddingIDs(ctx context.Context, model string, afterMemoID int32, limit int) ([]int32, error) {
	query := `SELECT memo.id FROM memo
		LEFT JOIN memo_embedding ON memo_embedding.memo_id = memo.id
		WHERE memo.id > ?
			AND (memo_embedding.memo_id IS NULL OR memo_embedding.model <> ? OR memo_embedding.memo_updated_ts <> UNIX_TIMESTAMP(memo.updated_ts))
		ORDER BY memo.id
		LIMIT ?`
	return d.queryMemoEmbeddingIDs(ctx, "failed to list stale memo embeddings", query, afterMemoID, model, limit)
}

func (d *DB) DeleteOrphanMemoEmbeddings(ctx context.Context) ([]int32, error) {
	ids, err := d.queryMemoEmbeddingIDs(ctx, "failed to list orphan memo embeddings", `SELECT memo_id FROM memo_embedding
		WHERE NOT EXISTS (SELECT 1 FROM memo WHERE memo.id = memo_embedding.memo_id)
		ORDER BY memo_id`)
	if err != nil || len(ids) == 0 {
		return ids, err
	}
	// Memo IDs are never reused, so a listed orphan is still an orphan.
	for start := 0; start < len(ids); start += 500 {
		chunk := ids[start:min(start+500, len(ids))]
		list, args := make([]string, 0, len(chunk)), make([]any, 0, len(chunk))
		for _, id := range chunk {
			args = append(args, id)
			list = append(list, "?")
		}
		if _, err := d.db.ExecContext(ctx, "DELETE FROM memo_embedding WHERE memo_id IN ("+strings.Join(list, ", ")+")", args...); err != nil {
			// The chunks before this one are gone; the rest stay orphans for the next pass.
			return ids[:start], errors.Wrap(err, "failed to delete orphan memo embeddings")
		}
	}
	return ids, nil
}

func (d *DB) DeleteAllMemoEmbeddings(ctx context.Context) error {
	if _, err := d.db.ExecContext(ctx, "DELETE FROM memo_embedding"); err != nil {
		return errors.Wrap(err, "failed to delete memo embeddings")
	}
	return nil
}

func (d *DB) GetMemoEmbeddingStats(ctx context.Context, model string) (*store.MemoEmbeddingStats, error) {
	stats := &store.MemoEmbeddingStats{}
	if err := d.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM memo").Scan(&stats.MemoCount); err != nil {
		return nil, errors.Wrap(err, "failed to count memos")
	}
	if err := d.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM memo_embedding
		JOIN memo ON memo.id = memo_embedding.memo_id
		WHERE memo_embedding.model = ? AND memo_embedding.memo_updated_ts = UNIX_TIMESTAMP(memo.updated_ts)`, model).Scan(&stats.IndexedCount); err != nil {
		return nil, errors.Wrap(err, "failed to count memo embeddings")
	}
	return stats, nil
}

func (d *DB) queryMemoEmbeddingIDs(ctx context.Context, message, query string, args ...any) ([]int32, error) {
	rows, err := d.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Wrap(err, message)
	}
	defer rows.Close()

	ids := []int32{}
	for rows.Next() {
		var id int32
		if err := rows.Scan(&id); err != nil {
			return nil, errors.Wrap(err, message)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, message)
	}
	return ids, nil
}
