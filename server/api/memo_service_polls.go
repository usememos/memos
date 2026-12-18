package api

import (
	"context"
	"strings"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/core/addon"
	"github.com/usememos/memos/core/poll"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

// memoPollSegment separates the memo from the poll in a MemoPoll name.
const memoPollSegment = "/polls/"

// resolvedMemoPoll is a poll the caller may read, bound to its memo.
type resolvedMemoPoll struct {
	memo       *store.Memo
	definition *poll.Definition
	viewer     *store.User
}

// resolveMemoPoll reads the memo of a MemoPoll name, checks the caller may
// read it exactly as any read of the memo, finds the poll in the memo's
// current content and binds the poll id to the memo.
func (s *APIService) resolveMemoPoll(ctx context.Context, name string) (*resolvedMemoPoll, error) {
	memoName, pollID, ok := strings.Cut(name, memoPollSegment)
	if !ok || !store.PollUIDPattern.MatchString(pollID) {
		return nil, status.Errorf(codes.InvalidArgument, "invalid poll name %q", name)
	}
	memoUID, err := ExtractMemoUIDFromName(memoName)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid memo name: %v", err)
	}
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get memo: %v", err)
	}
	if memo == nil {
		return nil, status.Errorf(codes.NotFound, "memo not found")
	}
	if err := s.checkMemoReadAccess(ctx, memo); err != nil {
		return nil, err
	}
	viewer, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user")
	}
	definition := poll.Find(memo.Content, pollID)
	if definition == nil {
		return nil, status.Errorf(codes.NotFound, "poll not found in memo")
	}
	if _, err := s.Store.EnsurePollBinding(ctx, pollID, memo.ID, definition.Hash()); err != nil {
		if errors.Is(err, store.ErrPollMemoMismatch) {
			return nil, status.Errorf(codes.FailedPrecondition, "poll id is used by another memo; insert a new poll instead of copying one")
		}
		return nil, status.Errorf(codes.Internal, "failed to bind poll: %v", err)
	}
	return &resolvedMemoPoll{memo: memo, definition: definition, viewer: viewer}, nil
}

// GetMemoPoll returns a poll's tally. Results stay readable while the polls addon is off.
func (s *APIService) GetMemoPoll(ctx context.Context, request *apipb.GetMemoPollRequest) (*apipb.MemoPoll, error) {
	resolved, err := s.resolveMemoPoll(ctx, request.Name)
	if err != nil {
		return nil, err
	}
	return s.buildMemoPoll(ctx, request.Name, resolved)
}

// errPollChangedMessage refuses a vote cast on options that are not the poll's
// options now.
const errPollChangedMessage = "the poll's options changed since you loaded it; reload the memo and vote again"

// VoteMemoPoll replaces the caller's selection on a poll.
func (s *APIService) VoteMemoPoll(ctx context.Context, request *apipb.VoteMemoPollRequest) (*apipb.MemoPoll, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user")
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	enabled, err := addon.Enabled(ctx, s.Store, addon.PollsID)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to read the polls addon: %v", err)
	}
	if !enabled {
		return nil, status.Errorf(codes.FailedPrecondition, "polls are turned off on this instance; results stay readable")
	}
	if len(request.OptionIndexes) > store.MaxPollOptions {
		return nil, status.Errorf(codes.InvalidArgument, "too many options selected")
	}
	resolved, err := s.resolveMemoPoll(ctx, request.Name)
	if err != nil {
		return nil, err
	}
	if resolved.memo.RowStatus != store.Normal {
		return nil, status.Errorf(codes.FailedPrecondition, "an archived memo's poll is closed")
	}
	// The indexes refer to the options the caller displayed. When those are not
	// the poll's options now, an index could select an option the caller never
	// saw, so the vote is refused and the caller reloads the memo.
	definitionHash := resolved.definition.Hash()
	displayed := poll.Definition{Type: request.DisplayedType, Options: request.DisplayedOptions}
	if displayed.Hash() != definitionHash {
		return nil, status.Errorf(codes.FailedPrecondition, "%s", errPollChangedMessage)
	}
	if err := resolved.definition.ValidateSelection(request.OptionIndexes); err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid selection: %v", err)
	}
	if err := s.Store.SetPollVotes(ctx, resolved.definition.ID, resolved.memo.ID, user.ID, definitionHash, request.OptionIndexes); err != nil {
		if errors.Is(err, store.ErrPollDefinitionChanged) {
			return nil, status.Errorf(codes.FailedPrecondition, "%s", errPollChangedMessage)
		}
		return nil, status.Errorf(codes.Internal, "failed to save vote: %v", err)
	}
	return s.buildMemoPoll(ctx, request.Name, resolved)
}

func (s *APIService) buildMemoPoll(ctx context.Context, name string, resolved *resolvedMemoPoll) (*apipb.MemoPoll, error) {
	votes, err := s.Store.ListPollVotes(ctx, resolved.definition.ID)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list votes: %v", err)
	}
	enabled, err := addon.Enabled(ctx, s.Store, addon.PollsID)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to read the polls addon: %v", err)
	}
	result := &apipb.MemoPoll{
		Name:                  name,
		OptionCounts:          make([]int32, len(resolved.definition.Options)),
		SelectedOptionIndexes: []int32{},
		CanVote:               enabled && resolved.viewer != nil && resolved.memo.RowStatus == store.Normal,
	}
	voters := map[int32]struct{}{}
	for _, vote := range votes {
		if vote.OptionIndex < 0 || int(vote.OptionIndex) >= len(result.OptionCounts) {
			continue
		}
		result.OptionCounts[vote.OptionIndex]++
		voters[vote.VoterID] = struct{}{}
		if resolved.viewer != nil && vote.VoterID == resolved.viewer.ID {
			result.SelectedOptionIndexes = append(result.SelectedOptionIndexes, vote.OptionIndex)
		}
	}
	result.VoterCount = int32(len(voters))
	return result, nil
}
