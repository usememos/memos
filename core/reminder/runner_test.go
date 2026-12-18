package reminder_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/core/addon"
	"github.com/usememos/memos/core/reminder"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

func listReminderInbox(ctx context.Context, t *testing.T, st *store.Store, userID int32) []*store.Inbox {
	t.Helper()
	messageType := storepb.InboxMessage_REMINDER
	inboxes, err := st.ListInboxes(ctx, &store.FindInbox{ReceiverID: &userID, MessageType: &messageType})
	require.NoError(t, err)
	return inboxes
}

func TestRunOnceDeliversDueRemindersOnlyWhileEnabled(t *testing.T) {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	user, err := st.CreateUser(ctx, &store.User{Username: "reminded", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	memo, err := st.CreateMemo(ctx, &store.Memo{UID: "due-soon", CreatorID: user.ID, Content: "!due(2030-01-01)", Visibility: store.Private})
	require.NoError(t, err)

	_, err = st.SetInstanceAddonEnabled(ctx, addon.RemindersID, true)
	require.NoError(t, err)
	setting, err := st.GetInstanceAddonsSetting(ctx)
	require.NoError(t, err)
	enabledAt := store.FindAddonState(setting, addon.RemindersID).GetUpdateTime()

	// Due one minute after the addon was turned on.
	due := enabledAt + 60
	require.NoError(t, st.SetMemoDueTime(ctx, memo.ID, memo.Content, &due))
	now := time.Unix(due-1, 0)
	runner := &reminder.Runner{Store: st, Interval: time.Minute, Now: func() time.Time { return now }}

	require.NoError(t, runner.RunOnce(ctx))
	require.Empty(t, listReminderInbox(ctx, t, st, user.ID), "not due yet")

	now = time.Unix(due, 0)
	require.NoError(t, runner.RunOnce(ctx))
	inboxes := listReminderInbox(ctx, t, st, user.ID)
	require.Len(t, inboxes, 1)
	require.Equal(t, memo.ID, inboxes[0].Message.GetReminder().GetMemoId())
	require.Equal(t, due, inboxes[0].Message.GetReminder().GetDueTime())

	require.NoError(t, runner.RunOnce(ctx))
	require.Len(t, listReminderInbox(ctx, t, st, user.ID), 1, "a reminder fires once")

	// While the addon is off nothing is delivered or consumed.
	next := due + 60
	require.NoError(t, st.SetMemoDueTime(ctx, memo.ID, memo.Content, &next))
	_, err = st.SetInstanceAddonEnabled(ctx, addon.RemindersID, false)
	require.NoError(t, err)
	now = time.Unix(next+1, 0)
	require.NoError(t, runner.RunOnce(ctx))
	require.Len(t, listReminderInbox(ctx, t, st, user.ID), 1)
	pending, err := st.ListDueMemoReminders(ctx, now.Unix(), 10)
	require.NoError(t, err)
	require.Len(t, pending, 1, "an off addon leaves reminders untouched")
}

func TestRunOnceSkipsBacklogFromBeforeEnabling(t *testing.T) {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	user, err := st.CreateUser(ctx, &store.User{Username: "backlog", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	memo, err := st.CreateMemo(ctx, &store.Memo{UID: "old-due", CreatorID: user.ID, Content: "!due(2020-01-01)", Visibility: store.Private})
	require.NoError(t, err)
	old := time.Date(2020, 1, 1, 23, 59, 59, 0, time.UTC).Unix()
	require.NoError(t, st.SetMemoDueTime(ctx, memo.ID, memo.Content, &old))
	_, err = st.SetInstanceAddonEnabled(ctx, addon.RemindersID, true)
	require.NoError(t, err)

	runner := reminder.NewRunner(st)
	require.NoError(t, runner.RunOnce(ctx))
	require.Empty(t, listReminderInbox(ctx, t, st, user.ID), "a reminder due before the addon was turned on is skipped")
	pending, err := st.ListDueMemoReminders(ctx, time.Now().Unix(), 10)
	require.NoError(t, err)
	require.Empty(t, pending, "and marked handled")
}
