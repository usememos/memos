package store

import (
	"context"

	"github.com/pkg/errors"

	"github.com/usememos/memos/markdown"
)

// MemoReminder is a memo's pending `!due(...)` reminder.
type MemoReminder struct {
	MemoID    int32
	CreatorID int32
	// DueTs is the due time in unix seconds.
	DueTs int64
}

// MemoDueTime returns the due time of the first valid `!due(...)` token in a
// memo's content, or nil when it has none. Every memo write records it in the
// same transaction as the content, so the reminder always matches the content.
func MemoDueTime(content string) *int64 {
	if due, ok := markdown.ExtractDueTime(content); ok {
		return &due
	}
	return nil
}

// SetMemoDueTime records the due time parsed from content, or removes it when
// dueTs is nil, only while the memo's content still equals content: a stale
// read never overwrites the due time of a newer edit, which recorded its own.
// A reminder fires once per due time: changing the due time arms it again,
// and saving the same due time does not.
func (s *Store) SetMemoDueTime(ctx context.Context, memoID int32, content string, dueTs *int64) error {
	if memoID <= 0 {
		return errors.New("memo id is required")
	}
	return s.driver.SetMemoDueTime(ctx, memoID, content, dueTs)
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
