package store

import (
	"context"
	stderrors "errors"
	"regexp"

	"github.com/pkg/errors"
)

// ErrPollMemoMismatch is returned when a poll id already bound to one memo is
// used through another. The first memo to use a poll id owns it, so copying a
// ```poll block into another memo cannot read or change the original's votes.
var ErrPollMemoMismatch = stderrors.New("poll belongs to a different memo")

// ErrPollDefinitionChanged is returned when a vote names options of a poll
// whose options or choice mode have changed since, so its indexes would select
// options the voter did not see.
var ErrPollDefinitionChanged = stderrors.New("poll options changed")

// PollUIDPattern is the shape of a poll id: a UUID, as the editor generates.
// The id comes from memo content and reaches URLs and SQL, so its shape is
// checked before either.
var PollUIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// MaxPollOptions bounds the options of one poll and the selections of one vote.
const MaxPollOptions = 64

// Poll binds a poll id written in a memo's ```poll block to that memo and to a
// hash of the block's options and choice mode. The question and options stay
// in the memo's content; the binding lets the server notice a copied block and
// an edit that changed the options, which invalidates earlier votes.
type Poll struct {
	ID             int32
	UID            string
	MemoID         int32
	DefinitionHash string
}

// PollVote is one user's selection of one option of a poll.
type PollVote struct {
	PollUID     string
	MemoID      int32
	VoterID     int32
	OptionIndex int32
}

// EnsurePollBinding creates or checks the binding of poll uid to memoID:
//   - no binding: binds uid to memoID and definitionHash;
//   - bound to another memo: returns ErrPollMemoMismatch;
//   - bound to memoID with another hash (the options were edited): deletes the
//     poll's votes, which no longer name well-defined options, and rebinds;
//   - otherwise: returns the binding unchanged.
func (s *Store) EnsurePollBinding(ctx context.Context, uid string, memoID int32, definitionHash string) (*Poll, error) {
	if !PollUIDPattern.MatchString(uid) {
		return nil, errors.New("invalid poll id")
	}
	if memoID <= 0 || definitionHash == "" {
		return nil, errors.New("poll binding requires a memo and a definition hash")
	}
	return s.driver.EnsurePollBinding(ctx, uid, memoID, definitionHash)
}

// ListPollVotes lists every vote on poll uid.
func (s *Store) ListPollVotes(ctx context.Context, uid string) ([]*PollVote, error) {
	return s.driver.ListPollVotes(ctx, uid)
}

// SetPollVotes replaces voterID's selections on poll uid with optionIndexes;
// an empty list withdraws the vote. Duplicate indexes count once. The caller
// must have checked the binding with EnsurePollBinding. definitionHash is the
// hash of the options the indexes refer to: when the binding's hash differs,
// nothing is written and ErrPollDefinitionChanged is returned.
func (s *Store) SetPollVotes(ctx context.Context, uid string, memoID, voterID int32, definitionHash string, optionIndexes []int32) error {
	if !PollUIDPattern.MatchString(uid) || memoID <= 0 || voterID <= 0 {
		return errors.New("poll vote requires a poll, a memo and a voter")
	}
	if len(optionIndexes) > MaxPollOptions {
		return errors.Errorf("at most %d options can be selected", MaxPollOptions)
	}
	seen := make(map[int32]struct{}, len(optionIndexes))
	unique := make([]int32, 0, len(optionIndexes))
	for _, index := range optionIndexes {
		if index < 0 {
			return errors.New("option index must not be negative")
		}
		if _, ok := seen[index]; ok {
			continue
		}
		seen[index] = struct{}{}
		unique = append(unique, index)
	}
	return s.driver.SetPollVotes(ctx, uid, memoID, voterID, definitionHash, unique)
}
