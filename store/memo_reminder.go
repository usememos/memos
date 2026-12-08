package store

import (
	"context"

	"github.com/pkg/errors"
)

// MemoReminder is a memo's pending `!due(...)` reminder.
type MemoReminder struct {
	MemoID    int32
	CreatorID int32
	// DueTs is the due time in unix seconds.
	DueTs int64
}

// SetMemoDueTime records the due time parsed from a memo's content, or removes
// it when dueTs is nil. A reminder fires once per due time: changing the due
// time arms it again, and saving the same due time does not.
func (s *Store) SetMemoDueTime(ctx context.Context, memoID int32, dueTs *int64) error {
	if memoID <= 0 {
		return errors.New("memo id is required")
	}
	return s.driver.SetMemoDueTime(ctx, memoID, dueTs)
}

// ListDueMemoReminders lists, earliest first, up to limit reminders of
// NORMAL memos that are due at or before now and have not fired for their
// current due time.
func (s *Store) ListDueMemoReminders(ctx context.Context, now int64, limit int) ([]*MemoReminder, error) {
	return s.driver.ListDueMemoReminders(ctx, now, limit)
}

// MarkMemoReminderFired records that the reminder for dueTs was handled. It
// does nothing when the memo's due time changed since it was listed, so the
// new due time still fires.
func (s *Store) MarkMemoReminderFired(ctx context.Context, memoID int32, dueTs int64) error {
	return s.driver.MarkMemoReminderFired(ctx, memoID, dueTs)
}
