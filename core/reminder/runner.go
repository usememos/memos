// Package reminder delivers the reminders of the reminders addon: when a
// memo's `!due(...)` time passes, its author gets an inbox notification.
package reminder

import (
	"context"
	"log/slog"
	"time"

	"github.com/pkg/errors"

	"github.com/usememos/memos/core/addon"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

// DefaultInterval is how often the runner looks for due reminders.
const DefaultInterval = time.Minute

// batchSize bounds the reminders handled per query.
const batchSize = 100

// Runner delivers due reminders while the reminders addon is on.
type Runner struct {
	Store    *store.Store
	Interval time.Duration
	// Now returns the current time; tests replace it.
	Now func() time.Time
	// OnDelivered, when set, is called with each reminder notification created.
	OnDelivered func(ctx context.Context, inbox *store.Inbox)
}

// NewRunner returns a Runner over the store with the default interval.
func NewRunner(s *store.Store) *Runner {
	return &Runner{Store: s, Interval: DefaultInterval, Now: time.Now}
}

// Run checks for due reminders at once and then every Interval until ctx ends.
// The addon's saved state is read on every check, so turning it on or off
// applies within one interval without a restart.
func (r *Runner) Run(ctx context.Context) {
	ticker := time.NewTicker(r.Interval)
	defer ticker.Stop()
	for {
		if err := r.RunOnce(ctx); err != nil && ctx.Err() == nil {
			slog.Error("failed to deliver reminders", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// RunOnce delivers every reminder due now. It does nothing while the addon is
// off. A reminder that came due before the addon was last turned on is marked
// handled without a notification, so turning reminders on does not deliver a
// backlog from the time they were off.
func (r *Runner) RunOnce(ctx context.Context) error {
	setting, err := r.Store.GetInstanceAddonsSetting(ctx)
	if err != nil {
		return errors.Wrap(err, "failed to read the addons setting")
	}
	state := store.FindAddonState(setting, addon.RemindersID)
	if !state.GetEnabled() {
		return nil
	}
	enabledSince := state.GetUpdateTime()
	now := r.Now().Unix()

	for {
		reminders, err := r.Store.ListDueMemoReminders(ctx, now, batchSize)
		if err != nil {
			return errors.Wrap(err, "failed to list due reminders")
		}
		handled := 0
		for _, reminder := range reminders {
			if err := r.handle(ctx, reminder, enabledSince); err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				// Left unmarked, it is tried again on the next check.
				slog.Error("failed to deliver reminder", slog.Int("memoID", int(reminder.MemoID)), slog.String("error", err.Error()))
				continue
			}
			handled++
		}
		// A full page that handled nothing would come back unchanged.
		if len(reminders) < batchSize || handled == 0 {
			return nil
		}
	}
}

func (r *Runner) handle(ctx context.Context, reminder *store.MemoReminder, enabledSince int64) error {
	if reminder.DueTs >= enabledSince {
		inbox, err := r.Store.CreateInbox(ctx, &store.Inbox{
			SenderID:   reminder.CreatorID,
			ReceiverID: reminder.CreatorID,
			Status:     store.UNREAD,
			Message: &storepb.InboxMessage{
				Type: storepb.InboxMessage_REMINDER,
				Payload: &storepb.InboxMessage_Reminder{
					Reminder: &storepb.InboxMessage_ReminderPayload{MemoId: reminder.MemoID, DueTime: reminder.DueTs},
				},
			},
		})
		if err != nil {
			return errors.Wrap(err, "failed to create reminder notification")
		}
		if r.OnDelivered != nil {
			r.OnDelivered(ctx, inbox)
		}
	}
	return r.Store.MarkMemoReminderFired(ctx, reminder.MemoID, reminder.DueTs)
}
