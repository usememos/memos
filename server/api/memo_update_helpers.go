package api

import (
	"context"
	"log/slog"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

// updatedMemoLocation returns the location that the update mask paths select.
// The path "location" replaces the whole location. A mask that the REST gateway
// infers from the request body names the fields inside it instead, and the
// fields it does not name keep their current values. A memo without a location
// has no coordinates to keep, so both must be named.
func updatedMemoLocation(current *storepb.MemoPayload_Location, input *apipb.Location, paths map[string]bool) (*apipb.Location, error) {
	if paths["location"] {
		return input, nil
	}
	if input == nil {
		return nil, status.Error(codes.InvalidArgument, "location is required to update its fields")
	}
	location := convertLocationFromStore(current)
	if location == nil {
		if !paths["location.latitude"] || !paths["location.longitude"] {
			return nil, status.Error(codes.InvalidArgument, "latitude and longitude are both required for a memo without a location")
		}
		location = &apipb.Location{}
	}
	if paths["location.placeholder"] {
		location.Placeholder = input.GetPlaceholder()
	}
	if paths["location.latitude"] {
		location.Latitude = input.GetLatitude()
	}
	if paths["location.longitude"] {
		location.Longitude = input.GetLongitude()
	}
	return location, nil
}

func (s *APIService) buildUpdatedMemoState(ctx context.Context, memoID int32) (*store.Memo, *store.Memo, *apipb.Memo, error) {
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{ID: &memoID})
	if err != nil {
		return nil, nil, nil, errors.Wrap(err, "failed to get memo")
	}
	if memo == nil {
		return nil, nil, nil, errors.New("memo not found")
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

	commentContext, err := s.loadMemoUpdateCommentContext(ctx, memo)
	if err != nil {
		return nil, nil, nil, err
	}

	return memo, commentContext, memoMessage, nil
}

func (s *APIService) loadMemoUpdateCommentContext(ctx context.Context, memo *store.Memo) (*store.Memo, error) {
	if memo.ParentUID == nil {
		return nil, nil
	}
	parent, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: memo.ParentUID})
	return parent, errors.Wrap(err, "failed to get comment context")
}

// finishDelegatedMemoUpdate dispatches effects from the committed memo before
// authorizing and building the editor's response.
func (s *APIService) finishDelegatedMemoUpdate(ctx context.Context, update *store.UpdateMemo, previousContent string) (*apipb.Memo, error) {
	s.SSEHub.publishMemoChanged()
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{ID: &update.ID})
	if err != nil {
		return nil, errors.Wrap(err, "failed to reload committed memo")
	}
	if memo == nil {
		return nil, status.Error(codes.NotFound, "memo not found")
	}
	if update.Content != nil {
		parent, err := s.loadMemoUpdateCommentContext(ctx, memo)
		if err != nil {
			slog.Warn("Failed to load memo mention context", slog.Any("err", err), slog.Int64("memo_id", int64(memo.ID)))
		} else {
			s.dispatchMemoMentionNotificationsBestEffort(ctx, memo, parent, previousContent, update.Policy.ActorUserID)
		}
	}
	name := buildMemoName(memo.UID)
	if err := s.dispatchMemoUpdatedWebhookAsCreator(ctx, memo.CreatorID, name); err != nil {
		slog.Warn("Failed to dispatch memo updated webhook", slog.Any("err", err))
	}
	// A successful archive or private transition ends the Space admin's read access.
	archiving := update.RowStatus != nil && *update.RowStatus == store.Archived
	makingPrivate := update.Visibility != nil && *update.Visibility == store.Private
	if update.Policy.SpaceAdminSpaceID != nil && (archiving || makingPrivate) {
		return &apipb.Memo{Name: name}, nil
	}
	return s.GetMemo(ctx, &apipb.GetMemoRequest{Name: name})
}

func (s *APIService) dispatchMemoUpdatedSideEffects(
	ctx context.Context,
	memoMessage *apipb.Memo,
) {
	if err := s.DispatchMemoUpdatedWebhook(ctx, memoMessage); err != nil {
		slog.Warn("Failed to dispatch memo updated webhook", slog.Any("err", err))
	}

	s.SSEHub.publishMemoChanged()
}
