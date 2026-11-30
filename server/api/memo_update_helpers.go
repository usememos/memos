package api

import (
	"context"
	"log/slog"

	"github.com/pkg/errors"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func (s *APIService) buildUpdatedMemoState(ctx context.Context, memoID int32, requireReadAccess bool) (*store.Memo, *store.Memo, *apipb.Memo, error) {
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{ID: &memoID})
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to get memo")
	}
	if memo == nil {
		return nil, nil, nil, errors.New("memo not found")
	}
	if requireReadAccess {
		// A delegated editor may lose read access after the edit commits.
		if err := s.checkMemoReadAccess(ctx, memo); err != nil {
			return nil, nil, nil, err
		}
	}

	reactions, err := s.Store.ListReactions(ctx, &store.FindReaction{
		MemoID: &memo.ID,
	})
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to list reactions")
	}
	attachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{
		MemoID: &memo.ID,
	})
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to list attachments")
	}
	relations, err := s.loadMemoRelations(ctx, memo)
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to load memo relations")
	}
	memoMessage, err := s.convertMemoFromStore(ctx, memo, reactions, attachments, relations)
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to convert memo")
	}

	var commentContext *store.Memo
	if memo.ParentUID != nil {
		commentContext, err = s.Store.GetMemo(ctx, &store.FindMemo{UID: memo.ParentUID})
		if err != nil {
			return nil, nil, nil, errors.Wrap(err, "failed to get comment context")
		}
	}

	return memo, commentContext, memoMessage, nil
}

func (s *APIService) dispatchMemoUpdatedSideEffects(
	ctx context.Context,
	memoMessage *apipb.Memo,
	readAsCreator bool,
) {
	if err := s.DispatchMemoUpdatedWebhook(ctx, memoMessage, readAsCreator); err != nil {
		slog.Warn("Failed to dispatch memo updated webhook", slog.Any("err", err))
	}

	s.SSEHub.publishMemoChanged()
}
