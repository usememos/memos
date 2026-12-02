package store

import (
	"context"

	"github.com/pkg/errors"
)

// MemoEditLockSeconds is the time an editor can hold a memo without renewing its lock.
const MemoEditLockSeconds = 90

// ErrMemoEditLocked means a different editing session holds the lock.
var ErrMemoEditLocked = errors.New("memo is being edited in another session")

// ErrMemoEditLockLost means the caller's session no longer holds the lock.
var ErrMemoEditLockLost = errors.New("memo edit lock expired")

// MemoEditLock identifies the memo and editing session to acquire or renew.
type MemoEditLock struct {
	MemoID      int32
	ActorUserID int32
	SessionHash string
	Renew       bool
}

// Unavailable reports the appropriate refusal when acquiring or renewing fails.
func (l *MemoEditLock) Unavailable() error {
	if l.Renew {
		return ErrMemoEditLockLost
	}
	return ErrMemoEditLocked
}

// AcquireMemoEditLock atomically reserves the memo for one editing session.
func (s *Store) AcquireMemoEditLock(ctx context.Context, lock *MemoEditLock) error {
	if lock == nil || lock.MemoID <= 0 || lock.ActorUserID <= 0 || lock.SessionHash == "" {
		return errors.New("memo edit lock requires a memo, actor, and session")
	}
	return s.driver.AcquireMemoEditLock(ctx, lock)
}

// ReleaseMemoEditLock clears the lock held by this session.
func (s *Store) ReleaseMemoEditLock(ctx context.Context, memoID int32, sessionHash string) error {
	return s.driver.ReleaseMemoEditLock(ctx, memoID, sessionHash)
}

// MemoEditLockState holds the lock and database clock read by a memo write transaction.
type MemoEditLockState struct {
	SessionHash string
	ExpiresTs   int64
	NowTs       int64
}

// Validate allows a live holder or a one-shot update while the memo is idle.
func (l MemoEditLockState) Validate(sessionHash string) error {
	if l.ExpiresTs <= l.NowTs {
		if sessionHash != "" {
			return ErrMemoEditLockLost
		}
		return nil
	}
	if sessionHash == "" || sessionHash != l.SessionHash {
		return ErrMemoEditLocked
	}
	return nil
}
