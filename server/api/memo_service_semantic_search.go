package api

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/core/memoembedding"
	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/store"
)

// maxSemanticSearchQueryLength is the longest query, in characters.
const maxSemanticSearchQueryLength = 1024

// SemanticSearchMemos lists the memos closest in meaning to a query.
func (s *APIService) SemanticSearchMemos(ctx context.Context, request *apipb.SemanticSearchMemosRequest) (*apipb.SemanticSearchMemosResponse, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user")
	}
	// Each query is sent to the AI provider, so an anonymous visitor cannot search.
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	query := strings.TrimSpace(request.Query)
	if query == "" || utf8.RuneCountInString(query) > maxSemanticSearchQueryLength {
		return nil, status.Errorf(codes.InvalidArgument, "provide a query of 1 to %d characters", maxSemanticSearchQueryLength)
	}
	setting, err := s.Store.GetInstanceAISetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get AI settings")
	}
	cfg, ok := memoembedding.ConfigFromSetting(setting)
	if !ok || s.MemoEmbedding == nil {
		return nil, status.Errorf(codes.FailedPrecondition, "semantic search is not configured")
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

	accessScope, _, err := s.resolveMemoAccessScope(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "%v", err)
	}
	memoFind := &store.FindMemo{Access: accessScope}
	state := store.Normal
	if request.State == apipb.State_ARCHIVED {
		// Archived memos are only visible to their creator.
		state = store.Archived
		memoFind.CreatorID = &user.ID
	}
	memoFind.RowStatus = &state
	if request.Filter != "" {
		if err := s.validateMemoFilterForUser(ctx, request.Filter, user); err != nil {
			return nil, err
		}
		memoFind.Filters = append(memoFind.Filters, request.Filter)
	}
	candidates, err := s.Store.ListMemoIDs(ctx, memoFind)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list memos: %v", err)
	}

	// Only a request that reaches the provider spends the budget: a query embedded
	// in the last few minutes, such as the next page or a refresh, is free.
	vector, cached := s.MemoEmbedding.CachedQuery(cfg, query)
	if !cached {
		if err := s.throttleAndCharge(ratelimit.ScopeSemanticSearchUser, userKey(user.ID), 1); err != nil {
			return nil, err
		}
		vector, err = s.MemoEmbedding.EmbedQuery(ctx, cfg, query)
		if err != nil {
			if ctx.Err() != nil {
				return nil, status.FromContextError(ctx.Err()).Err()
			}
			// The caller gets a fixed message and a reason; the cause goes to the log.
			failure := ai.ClassifyFailure(err)
			logAIFailure("semantic_search", cfg.Provider, cfg.Model, failure)
			return nil, newAIFailureError("failed to search memos: ", cfg.Provider, failure)
		}
	}
	ranked, err := s.MemoEmbedding.Rank(ctx, cfg, vector, candidates)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to rank memos: %v", err)
	}

	response := &apipb.SemanticSearchMemosResponse{Memos: []*apipb.Memo{}}
	if offset >= len(ranked) {
		return response, nil
	}
	page := ranked[offset:min(offset+limit, len(ranked))]
	if offset+limit < len(ranked) {
		if response.NextPageToken, err = getPageToken(limit, offset+limit); err != nil {
			return nil, status.Errorf(codes.Internal, "failed to get next page token, error: %v", err)
		}
	}
	// The page is loaded under the same scope it was ranked in, so a memo whose
	// access changed during the provider call is left out.
	memoFind.IDList = page
	memos, err := s.Store.ListMemos(ctx, memoFind)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list memos: %v", err)
	}
	// Restore the ranking, which the memo list does not keep.
	order := make(map[int32]int, len(page))
	for i, memoID := range page {
		order[memoID] = i
	}
	slices.SortFunc(memos, func(a, b *store.Memo) int { return order[a.ID] - order[b.ID] })
	if response.Memos, err = s.convertMemosFromStore(ctx, memos, request.View); err != nil {
		return nil, err
	}
	return response, nil
}
