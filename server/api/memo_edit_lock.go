package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strconv"

	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/internal/identifier"
	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

// AcquireMemoEditLock reserves a memo for a qualifying editor's session.
func (s *APIService) AcquireMemoEditLock(ctx context.Context, request *apipb.AcquireMemoEditLockRequest) (*apipb.MemoEditLock, error) {
	memo, user, err := s.resolveMemoEditLockTarget(ctx, request.GetName())
	if err != nil {
		return nil, err
	}
	if !access.CanManageMemo(user, memo) {
		allowed, err := access.CanEditSpaceMemoContent(ctx, s.Store, memo, user)
		if err != nil {
			return nil, status.Error(codes.Internal, "failed to resolve memo edit permissions")
		}
		if !allowed {
			return nil, status.Error(codes.PermissionDenied, "permission denied")
		}
	}
	sessionHash, err := memoEditSessionHash(user.ID, request.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := s.throttleAndCharge(ratelimit.ScopeWriteUser, userKey(user.ID), 1); err != nil {
		return nil, err
	}
	if err := s.Store.AcquireMemoEditLock(ctx, &store.MemoEditLock{
		MemoID: memo.ID, ActorUserID: user.ID, SessionHash: sessionHash, Renew: request.GetRenew(),
	}); err != nil {
		return nil, mapMemoWriteError(err, "failed to acquire memo edit lock")
	}
	return &apipb.MemoEditLock{ExpiresInSeconds: store.MemoEditLockSeconds}, nil
}

// ReleaseMemoEditLock ends a memo edit session. A late release is harmless.
func (s *APIService) ReleaseMemoEditLock(ctx context.Context, request *apipb.ReleaseMemoEditLockRequest) (*emptypb.Empty, error) {
	memo, user, err := s.resolveMemoEditLockTarget(ctx, request.GetName())
	if status.Code(err) == codes.NotFound {
		return &emptypb.Empty{}, nil
	}
	if err != nil {
		return nil, err
	}
	sessionHash, err := memoEditSessionHash(user.ID, request.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := s.Store.ReleaseMemoEditLock(ctx, memo.ID, sessionHash); err != nil {
		return nil, status.Error(codes.Internal, "failed to release memo edit lock")
	}
	return &emptypb.Empty{}, nil
}

func (s *APIService) resolveMemoEditLockTarget(ctx context.Context, name string) (*store.Memo, *store.User, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, nil, status.Error(codes.Internal, "failed to get current user")
	}
	if user == nil {
		return nil, nil, status.Error(codes.Unauthenticated, "user not authenticated")
	}
	uid, err := ExtractMemoUIDFromName(name)
	if err != nil {
		return nil, nil, status.Error(codes.InvalidArgument, "invalid memo name")
	}
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
	if err != nil {
		return nil, nil, status.Error(codes.Internal, "failed to get memo")
	}
	if memo == nil {
		return nil, nil, status.Error(codes.NotFound, "memo not found")
	}
	return memo, user, nil
}

func memoEditSessionHash(actorID int32, sessionID string) (string, error) {
	if !identifier.UIDMatcher.MatchString(sessionID) {
		return "", status.Error(codes.InvalidArgument, "invalid memo edit session ID")
	}
	digest := sha256.Sum256([]byte(strconv.FormatInt(int64(actorID), 10) + "/" + sessionID))
	return hex.EncodeToString(digest[:]), nil
}

func memoEditLockError(err error, reason string) error {
	st := status.New(codes.Aborted, err.Error())
	detailed, detailErr := st.WithDetails(&errdetails.ErrorInfo{Reason: reason, Domain: errorInfoDomain})
	if detailErr != nil {
		return st.Err()
	}
	return detailed.Err()
}
