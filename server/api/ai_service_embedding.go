package api

import (
	"context"
	"math"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/usememos/memos/core/memoembedding"
	apipb "github.com/usememos/memos/proto/gen/api"
)

// GetEmbeddingIndexStatus reports how far the instance has indexed its memos for semantic search.
func (s *APIService) GetEmbeddingIndexStatus(ctx context.Context, _ *apipb.GetEmbeddingIndexStatusRequest) (*apipb.EmbeddingIndexStatus, error) {
	if err := s.requireAdmin(ctx); err != nil {
		return nil, err
	}
	if s.MemoEmbedding == nil {
		return nil, status.Errorf(codes.FailedPrecondition, "semantic search is not available")
	}
	setting, err := s.Store.GetInstanceAISetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get AI settings")
	}
	cfg, _ := memoembedding.ConfigFromSetting(setting)
	indexStatus, err := s.MemoEmbedding.Status(ctx, cfg)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get the index status: %v", err)
	}
	response := &apipb.EmbeddingIndexStatus{
		MemoCount:    int32(min(indexStatus.MemoCount, math.MaxInt32)),
		IndexedCount: int32(min(indexStatus.IndexedCount, math.MaxInt32)),
	}
	if failure := indexStatus.LastFailure; failure != nil {
		response.LastFailureReason = aiFailureResponseFor(failure.Kind).reason
		response.LastFailureTime = timestamppb.New(indexStatus.LastFailureTime)
	}
	return response, nil
}
