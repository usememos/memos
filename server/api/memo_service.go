package api

import (
	"context"
	stderrors "errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"

	"github.com/usememos/memos/core/memopayload"
	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

const maxBatchGetLinkMetadata = 10

func (s *APIService) CreateMemo(ctx context.Context, request *apipb.CreateMemoRequest) (*apipb.Memo, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get user")
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if err := s.throttleAndCharge(ratelimit.ScopeWriteUser, userKey(user.ID), 1); err != nil {
		return nil, err
	}
	if request.Memo == nil {
		return nil, status.Errorf(codes.InvalidArgument, "memo is required")
	}
	memoUID, err := ValidateAndGenerateUID(request.MemoId)
	if err != nil {
		return nil, err
	}
	if request.Memo.GetParent() == buildMemoName(memoUID) {
		return nil, status.Error(codes.InvalidArgument, "a memo cannot comment on itself")
	}

	memo, err := s.createMemoWithUID(ctx, user, request.Memo, memoUID)
	if err == nil || request.MemoId == "" || status.Code(err) == codes.AlreadyExists {
		return memo, err
	}
	// A committed create can make its own retry fail validation (bound files,
	// exhausted quota, or a parent since archived). Check only failed creates
	// with a client ID, and only for a memo belonging to this caller.
	existing, lookupErr := s.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID, CreatorID: &user.ID, ExcludeContent: true})
	if lookupErr != nil {
		return nil, status.Errorf(codes.Internal, "failed to check memo creation: %v", lookupErr)
	}
	if existing != nil {
		return nil, status.Errorf(codes.AlreadyExists, "memo with ID %q already exists", memoUID)
	}
	return nil, err
}

func (s *APIService) createMemoWithUID(ctx context.Context, user *store.User, input *apipb.Memo, memoUID string) (*apipb.Memo, error) {
	// A memo that names a parent is a comment on it. The parent is resolved and
	// authorized before anything is written.
	var parentMemo *store.Memo
	if parentName := input.GetParent(); parentName != "" {
		var err error
		parentMemo, err = s.resolveMemoCommentParent(ctx, parentName)
		if err != nil {
			return nil, err
		}
	}

	prepared, err := s.prepareMemoCreate(ctx, user, input, memoUID)
	if err != nil {
		return nil, err
	}
	// A comment is a memo row, so it counts against the memo limit too.
	if err := s.checkMemoQuota(ctx, user.ID); err != nil {
		return nil, err
	}

	var commentContextMemoID *int32
	createFailure := "failed to create memo"
	if parentMemo != nil {
		commentContextMemoID = &parentMemo.ID
		createFailure = "failed to create memo comment"
	}
	if err := s.createMemoWithMutation(ctx, user, prepared.memo, commentContextMemoID, prepared.attachments, prepared.requiredAttachmentIDs, prepared.referenceRelations, false); err != nil {
		return nil, mapMemoCreateError(err, memoUID, createFailure)
	}
	memo := prepared.memo
	if parentMemo != nil {
		memo.ParentUID = &parentMemo.UID
	}

	attachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{
		MemoID: &memo.ID,
	})
	if err != nil {
		return nil, errors.Wrap(err, "failed to get memo attachments")
	}

	relations, err := s.loadMemoRelations(ctx, memo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to load memo relations")
	}
	memoMessage, err := s.convertMemoFromStore(ctx, memo, nil, attachments, relations)
	if err != nil {
		return nil, errors.Wrap(err, "failed to convert memo")
	}
	if parentMemo != nil {
		s.createMemoCommentNotification(ctx, user.ID, memo, parentMemo)
		if err := s.DispatchMemoCommentCreatedWebhook(ctx, memo, parentMemo, parentMemo.CreatorID); err != nil {
			slog.Warn("Failed to dispatch memo comment created webhook", slog.Any("err", err))
		}
	} else if err := s.DispatchMemoCreatedWebhook(ctx, memoMessage); err != nil {
		// Try to dispatch webhook when memo is created.
		slog.Warn("Failed to dispatch memo created webhook", slog.Any("err", err))
	}

	s.SSEHub.publishMemoChanged()
	s.MemoEmbedding.NotifyMemos(memo.ID)

	s.dispatchMemoMentionNotificationsBestEffort(ctx, memo, parentMemo, "", user.ID)

	return memoMessage, nil
}

func (s *APIService) ListMemos(ctx context.Context, request *apipb.ListMemosRequest) (*apipb.ListMemosResponse, error) {
	// Comments are memos and are listed with them; a caller narrows to
	// top-level memos with the filter `parent == null`.
	memoFind := &store.FindMemo{}
	accessScope, currentUser, err := s.resolveMemoAccessScope(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "%v", err)
	}
	// An anonymous caller may only list at all when the instance permits it.
	if currentUser == nil && !accessScope.AllowPublic {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	memoFind.Access = accessScope

	if request.State == apipb.State_ARCHIVED {
		state := store.Archived
		memoFind.RowStatus = &state
		// Archived memos are only visible to their creator.
		if currentUser == nil {
			return &apipb.ListMemosResponse{}, nil
		}
		memoFind.CreatorID = &currentUser.ID
	} else {
		state := store.Normal
		memoFind.RowStatus = &state
	}

	// Parse order_by field (replaces the old sort and direction fields)
	if request.OrderBy != "" {
		if err := s.parseMemoOrderBy(request.OrderBy, memoFind); err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid order_by: %v", err)
		}
	} else {
		// Default ordering by create_time desc.
		memoFind.OrderByTimeAsc = false
	}

	if request.Filter != "" {
		if err := s.validateMemoFilterForUser(ctx, request.Filter, currentUser); err != nil {
			return nil, err
		}
		memoFind.Filters = append(memoFind.Filters, request.Filter)
	}

	var limit, offset int
	if request.PageToken != "" {
		var pageToken apipb.PageToken
		if err := unmarshalPageToken(request.PageToken, &pageToken); err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid page token: %v", err)
		}
		limit = normalizePageSize(pageToken.Limit)
		offset = max(int(pageToken.Offset), 0)
	} else {
		limit = normalizePageSize(request.PageSize)
	}
	limit = min(limit, MaxPageSize)
	limitPlusOne := limit + 1
	memoFind.Limit = &limitPlusOne
	memoFind.Offset = &offset
	memos, err := s.Store.ListMemos(ctx, memoFind)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list memos: %v", err)
	}

	memoMessages := []*apipb.Memo{}
	nextPageToken := ""
	if len(memos) == limitPlusOne {
		memos = memos[:limit]
		nextPageToken, err = getPageToken(limit, offset+limit)
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to get next page token, error: %v", err)
		}
	}

	if len(memos) == 0 {
		response := &apipb.ListMemosResponse{
			Memos:         memoMessages,
			NextPageToken: nextPageToken,
		}
		return response, nil
	}

	memoMessages, err = s.convertMemosFromStore(ctx, memos, request.View)
	if err != nil {
		return nil, err
	}

	response := &apipb.ListMemosResponse{
		Memos:         memoMessages,
		NextPageToken: nextPageToken,
	}
	return response, nil
}

// convertMemosFromStore converts memos for a list response, loading their
// reactions, attachments, relations, comment counts and creators in batches.
// A memo whose creator no longer exists is left out. The summary view leaves the
// content, reactions, attachments and relations empty and does not load the last three.
func (s *APIService) convertMemosFromStore(ctx context.Context, memos []*store.Memo, view apipb.MemoResponseView) ([]*apipb.Memo, error) {
	memoMessages := []*apipb.Memo{}
	reactionMap := make(map[int32][]*store.Reaction)

	attachmentMap := make(map[int32][]*store.Attachment)
	memoIDs := make([]int32, 0, len(memos))

	for _, m := range memos {
		memoIDs = append(memoIDs, m.ID)
	}

	var reactions []*store.Reaction
	var relationMap map[int32][]*apipb.MemoRelation
	summary := view == apipb.MemoResponseView_MEMO_RESPONSE_VIEW_SUMMARY
	if !summary {
		var err error
		// REACTIONS
		reactions, err = s.Store.ListReactions(ctx, &store.FindReaction{MemoIDList: memoIDs})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to list reactions")
		}
		for _, reaction := range reactions {
			reactionMap[reaction.MemoID] = append(reactionMap[reaction.MemoID], reaction)
		}

		// ATTACHMENTS
		attachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{MemoIDList: memoIDs})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to list attachments")
		}
		for _, attachment := range attachments {
			attachmentMap[*attachment.MemoID] = append(attachmentMap[*attachment.MemoID], attachment)
		}

		// RELATIONS (batch load to avoid N+1)
		relationMap, err = s.batchConvertMemoRelations(ctx, memos, false)
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to batch load memo relations")
		}
	}
	commentCounts, err := s.batchCountMemoComments(ctx, memos)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to count memo comments")
	}
	creatorIDs := make([]int32, 0, len(memos)+len(reactions))
	for _, memo := range memos {
		creatorIDs = append(creatorIDs, memo.CreatorID)
	}
	for _, reaction := range reactions {
		creatorIDs = append(creatorIDs, reaction.CreatorID)
	}
	creatorMap, err := s.listUsersByID(ctx, creatorIDs)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list memo creators: %v", err)
	}
	for _, memo := range memos {
		reactions := reactionMap[memo.ID]
		attachments := attachmentMap[memo.ID]
		relations := relationMap[memo.ID]

		memoMessage, err := s.convertMemoFromStoreWithCreators(ctx, memo, reactions, attachments, relations, creatorMap)
		if err != nil {
			if stderrors.Is(err, errMemoCreatorNotFound) {
				slog.Warn("Skipping memo with missing creator",
					slog.Int64("memo_id", int64(memo.ID)),
					slog.String("memo_uid", memo.UID),
					slog.Int64("creator_id", int64(memo.CreatorID)),
				)
				continue
			}
			return nil, errors.Wrap(err, "failed to convert memo")
		}
		memoMessage.CommentCount = commentCounts[memo.ID]
		if summary {
			memoMessage.Content = ""
		}

		memoMessages = append(memoMessages, memoMessage)
	}
	return memoMessages, nil
}

func (s *APIService) GetMemo(ctx context.Context, request *apipb.GetMemoRequest) (*apipb.Memo, error) {
	memoUID, err := ExtractMemoUIDFromName(request.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid memo name: %v", err)
	}
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{
		UID: &memoUID,
	})
	if err != nil {
		return nil, err
	}
	if memo == nil {
		return nil, status.Errorf(codes.NotFound, "memo not found")
	}

	if err := s.checkMemoReadAccess(ctx, memo); err != nil {
		return nil, err
	}

	reactions, err := s.Store.ListReactions(ctx, &store.FindReaction{
		MemoID: &memo.ID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list reactions")
	}

	attachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{
		MemoID: &memo.ID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list attachments")
	}

	relations, err := s.loadMemoRelations(ctx, memo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to load memo relations")
	}
	memoMessage, err := s.convertMemoFromStore(ctx, memo, reactions, attachments, relations)
	if err != nil {
		if stderrors.Is(err, errMemoCreatorNotFound) {
			return nil, status.Errorf(codes.NotFound, "memo creator not found")
		}
		return nil, errors.Wrap(err, "failed to convert memo")
	}
	return memoMessage, nil
}

// UpdateMemo updates an existing memo.
func (s *APIService) UpdateMemo(ctx context.Context, request *apipb.UpdateMemoRequest) (*apipb.Memo, error) {
	if request.Memo == nil {
		return nil, status.Errorf(codes.InvalidArgument, "memo is required")
	}
	memoUID, err := ExtractMemoUIDFromName(request.Memo.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid memo name: %v", err)
	}
	if request.UpdateMask == nil || len(request.UpdateMask.Paths) == 0 {
		return nil, status.Errorf(codes.InvalidArgument, "update mask is required")
	}

	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get memo: %v", err)
	}
	if memo == nil {
		return nil, status.Errorf(codes.NotFound, "memo not found")
	}

	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user")
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	update := &store.UpdateMemo{
		ID: memo.ID,
	}
	updatePaths := make(map[string]bool, len(request.UpdateMask.Paths))
	for _, path := range request.UpdateMask.Paths {
		updatePaths[path] = true
	}
	policy, err := s.authorizeMemoManagement(ctx, memo, user)
	if err != nil {
		return nil, err
	}
	update.Policy = policy
	nextSpaceID := memo.SpaceID
	if updatePaths["space"] {
		if request.Memo.Space == nil || request.Memo.GetSpace() == "" {
			nextSpaceID = nil
			update.ClearSpace = true
		} else {
			target, err := s.resolveSpaceForMemoPlacement(ctx, request.Memo.GetSpace(), user)
			if err != nil {
				return nil, err
			}
			nextSpaceID = &target.ID
			update.SpaceID = &target.ID
			update.ClearSpace = false
		}
	}

	nextVisibility := memo.Visibility
	if updatePaths["visibility"] {
		nextVisibility, err = validateUpdateMemoVisibility(request.Memo.Visibility)
		if err != nil {
			return nil, err
		}
		update.Visibility = &nextVisibility
	}
	spaceChanged := !sameOptionalInt32(memo.SpaceID, nextSpaceID)
	// A removed author receives a lifecycle exception only for a real withdraw
	// or move. Merely including the current Space in the mask must not smuggle
	// an audience-only mutation past membership checks.
	policy.LifecycleOnly = policy.SpaceAdminSpaceID == nil && spaceChanged && (len(updatePaths) == 1 || (len(updatePaths) == 2 && updatePaths["visibility"]))
	if nextVisibility == store.SpaceAudience && nextSpaceID == nil {
		return nil, status.Errorf(codes.InvalidArgument, "SPACE visibility requires a space")
	}
	if memo.Visibility == store.SpaceAudience && spaceChanged && !updatePaths["visibility"] {
		return nil, status.Errorf(codes.InvalidArgument, "moving a memo with SPACE visibility requires an explicit visibility update")
	}
	if memo.Visibility == store.SpaceAudience && nextSpaceID == nil && nextVisibility == store.SpaceAudience {
		return nil, status.Errorf(codes.InvalidArgument, "unassigning a memo with SPACE visibility requires a replacement visibility")
	}
	previousContent := memo.Content
	contentUpdated := updatePaths["content"]
	nextMemo := store.Memo{Content: memo.Content}
	// Without a location change, persist only fields derived from the new text.
	locationUpdated := slices.ContainsFunc(request.UpdateMask.Paths, func(path string) bool {
		return path == "location" || strings.HasPrefix(path, "location.")
	})
	if locationUpdated {
		nextMemo.Payload = proto.CloneOf(memo.Payload)
	}

	for _, path := range request.UpdateMask.Paths {
		switch path {
		case "visibility", "space", "attachments", "relations":
			// Placement and audience are handled above, attachments and relations below.
			continue
		case "content":
			if err := s.checkMemoContentQuota(ctx, memo.CreatorID, request.Memo.Content); err != nil {
				return nil, err
			}
			nextMemo.Content = request.Memo.Content
			if err := memopayload.RebuildMemoPayload(ctx, &nextMemo, s.MarkdownService); err != nil {
				return nil, status.Errorf(codes.Internal, "failed to rebuild memo payload: %v", err)
			}
			update.Content = &nextMemo.Content
			if !locationUpdated {
				update.DerivedPayload = nextMemo.Payload
			} else {
				update.Payload = nextMemo.Payload
			}
		case "pinned":
			update.Pinned = &request.Memo.Pinned
		case "state":
			rowStatus, err := validateUpdateState(request.Memo.State)
			if err != nil {
				return nil, err
			}
			update.RowStatus = &rowStatus
		case "create_time":
			if request.Memo.CreateTime == nil || !request.Memo.CreateTime.IsValid() {
				return nil, status.Errorf(codes.InvalidArgument, "create_time is invalid")
			}
			createdTs := request.Memo.CreateTime.AsTime().Unix()
			update.CreatedTs = &createdTs
		case "update_time":
			updatedTsSec := time.Now().Unix()
			if request.Memo.UpdateTime != nil {
				if !request.Memo.UpdateTime.IsValid() {
					return nil, status.Errorf(codes.InvalidArgument, "update_time is invalid")
				}
				updatedTsSec = request.Memo.UpdateTime.AsTime().Unix()
			}
			update.UpdatedTs = &updatedTsSec
		case "display_time":
			return nil, status.Errorf(codes.InvalidArgument, "display_time is not supported")
		case "location", "location.placeholder", "location.latitude", "location.longitude":
			location, err := updatedMemoLocation(memo.Payload.GetLocation(), request.Memo.Location, updatePaths)
			if err != nil {
				return nil, err
			}
			if err := validateMemoLocation(location); err != nil {
				return nil, err
			}
			if nextMemo.Payload == nil {
				nextMemo.Payload = &storepb.MemoPayload{}
			}
			nextMemo.Payload.Location = convertLocationToStore(location)
			update.Payload = nextMemo.Payload
		default:
			return nil, status.Errorf(codes.InvalidArgument, "invalid update path: %s", path)
		}
	}

	var preparedAttachments *preparedMemoAttachments
	if updatePaths["attachments"] {
		preparedAttachments, err = s.prepareMemoAttachments(ctx, user, memo, request.Memo.Attachments)
		if err != nil {
			return nil, err
		}
	}
	var relations *[]*store.MemoRelation
	if updatePaths["relations"] {
		prepared, err := s.prepareMemoRelations(ctx, memo, request.Memo.Relations)
		if err != nil {
			return nil, err
		}
		relations = &prepared
	}
	var requiredAttachmentIDs []int32
	if contentUpdated || preparedAttachments != nil {
		var finalAttachments []*store.Attachment
		if preparedAttachments != nil {
			finalAttachments = preparedAttachments.normalized
		} else {
			finalAttachments, err = s.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &memo.ID})
			if err != nil {
				return nil, status.Errorf(codes.Internal, "failed to list attachments")
			}
		}
		requiredAttachmentIDs, err = s.resolveMemoAttachmentReferences(nextMemo.Content, finalAttachments)
		if err != nil {
			return nil, err
		}
	}

	if contentUpdated || preparedAttachments != nil || relations != nil {
		if err := s.applyMemoMutation(ctx, memo, preparedAttachments, update, requiredAttachmentIDs, relations); err != nil {
			return nil, err
		}
	} else if err = s.Store.UpdateMemo(ctx, update); err != nil {
		return nil, mapMemoWriteError(err, "failed to update memo")
	}

	if contentUpdated {
		s.MemoEmbedding.NotifyMemos(memo.ID)
	}
	if user.ID != memo.CreatorID {
		return s.finishDelegatedMemoUpdate(ctx, update, previousContent)
	}
	memo, commentContext, memoMessage, err := s.buildUpdatedMemoState(ctx, memo.ID)
	if err != nil {
		return nil, errors.Wrap(err, "failed to build updated memo state")
	}
	if contentUpdated {
		s.dispatchMemoMentionNotificationsBestEffort(ctx, memo, commentContext, previousContent, user.ID)
	}
	s.dispatchMemoUpdatedSideEffects(ctx, memoMessage)
	return memoMessage, nil
}

func (s *APIService) DeleteMemo(ctx context.Context, request *apipb.DeleteMemoRequest) (*emptypb.Empty, error) {
	memoUID, err := ExtractMemoUIDFromName(request.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid memo name: %v", err)
	}
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{
		UID: &memoUID,
	})
	if err != nil {
		return nil, err
	}
	if memo == nil {
		return nil, status.Errorf(codes.NotFound, "memo not found")
	}

	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user")
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	policy, err := s.authorizeMemoManagement(ctx, memo, user)
	if err != nil {
		return nil, err
	}
	// Only send the creator a projection they could read before deletion.
	deletedMemoMessage, err := s.getMemoAsCreator(ctx, memo.CreatorID, request.Name)
	if err != nil {
		return nil, err
	}

	deleteResult, err := s.Store.DeleteMemoWithPolicy(ctx, &store.DeleteMemoWithPolicy{MemoID: memo.ID, ActorUserID: user.ID, SpaceAdminSpaceID: policy.SpaceAdminSpaceID})
	if err != nil {
		switch {
		case stderrors.Is(err, store.ErrMemoPermissionDenied), stderrors.Is(err, store.ErrSpacePermissionDenied), stderrors.Is(err, store.ErrSpaceNotFound):
			return nil, status.Error(codes.PermissionDenied, "permission denied")
		case stderrors.Is(err, store.ErrMemoMutationConflict):
			return nil, status.Error(codes.FailedPrecondition, "memo changed or no longer exists")
		default:
			return nil, status.Errorf(codes.Internal, "failed to delete memo: %v", err)
		}
	}
	if deleteResult == nil {
		return nil, status.Error(codes.Internal, "memo was deleted without authorization state")
	}

	s.SSEHub.publishMemoChanged()
	if deletedMemoMessage != nil && deleteResult.ActorCanRead {
		if err := s.DispatchMemoDeletedWebhook(ctx, deletedMemoMessage); err != nil {
			slog.Warn("Failed to dispatch memo deleted webhook", slog.Any("err", err))
		}
	}
	if err := s.cleanupDeletedAttachmentStorage(ctx, deleteResult.Attachments); err != nil {
		return nil, status.Errorf(codes.Internal, "memo was deleted but attachment storage cleanup failed: %v", err)
	}

	return &emptypb.Empty{}, nil
}

// DispatchMemoCreatedWebhook dispatches webhook when memo is created.
