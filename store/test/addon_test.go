package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/store"
)

const testPollUID = "0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f"

func TestInstanceAddonsSetting(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()

	enabled, err := ts.IsAddonEnabled(ctx, "polls")
	require.NoError(t, err)
	require.False(t, enabled, "an addon never saved is off")

	setting, err := ts.SetInstanceAddonEnabled(ctx, "polls", true)
	require.NoError(t, err)
	first := store.FindAddonState(setting, "polls")
	require.True(t, first.GetEnabled())
	require.NotZero(t, first.GetUpdateTime())

	// An addon this binary does not know is kept alongside.
	_, err = ts.SetInstanceAddonEnabled(ctx, "future-addon", true)
	require.NoError(t, err)

	// Saving the stored value again changes nothing.
	setting, err = ts.SetInstanceAddonEnabled(ctx, "polls", true)
	require.NoError(t, err)
	require.Equal(t, first.GetUpdateTime(), store.FindAddonState(setting, "polls").GetUpdateTime())

	_, err = ts.SetInstanceAddonEnabled(ctx, "polls", false)
	require.NoError(t, err)
	setting, err = ts.GetInstanceAddonsSetting(ctx)
	require.NoError(t, err)
	require.False(t, store.FindAddonState(setting, "polls").GetEnabled())
	require.True(t, store.FindAddonState(setting, "future-addon").GetEnabled())

	_, err = ts.SetInstanceAddonEnabled(ctx, "Bad ID", true)
	require.ErrorIs(t, err, store.ErrInvalidAddonID)
}

func TestPollBindingAndVotes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()
	user, err := createTestingHostUser(ctx, ts)
	require.NoError(t, err)
	voter, err := createTestingUserWithRole(ctx, ts, "voter", store.RoleUser)
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{UID: "poll-memo", CreatorID: user.ID, Content: "poll", Visibility: store.Public})
	require.NoError(t, err)
	other, err := ts.CreateMemo(ctx, &store.Memo{UID: "poll-copy", CreatorID: user.ID, Content: "copy", Visibility: store.Public})
	require.NoError(t, err)

	_, err = ts.EnsurePollBinding(ctx, testPollUID, memo.ID, "hash-a")
	require.NoError(t, err)
	_, err = ts.EnsurePollBinding(ctx, testPollUID, other.ID, "hash-a")
	require.ErrorIs(t, err, store.ErrPollMemoMismatch, "a copied poll block cannot reuse the votes")

	require.NoError(t, ts.SetPollVotes(ctx, testPollUID, memo.ID, voter.ID, []int32{1, 1, 0}))
	require.NoError(t, ts.SetPollVotes(ctx, testPollUID, memo.ID, user.ID, []int32{1}))
	votes, err := ts.ListPollVotes(ctx, testPollUID)
	require.NoError(t, err)
	require.Len(t, votes, 3, "duplicate indexes count once")

	// Replacing a ballot keeps other voters' votes.
	require.NoError(t, ts.SetPollVotes(ctx, testPollUID, memo.ID, voter.ID, nil))
	votes, err = ts.ListPollVotes(ctx, testPollUID)
	require.NoError(t, err)
	require.Len(t, votes, 1)

	// Editing the options invalidates the votes.
	_, err = ts.EnsurePollBinding(ctx, testPollUID, memo.ID, "hash-b")
	require.NoError(t, err)
	votes, err = ts.ListPollVotes(ctx, testPollUID)
	require.NoError(t, err)
	require.Empty(t, votes)

	// Deleting a voter removes their votes; deleting the memo removes the poll.
	require.NoError(t, ts.SetPollVotes(ctx, testPollUID, memo.ID, voter.ID, []int32{0}))
	_, err = ts.DeleteUser(ctx, &store.DeleteUser{ID: voter.ID})
	require.NoError(t, err)
	votes, err = ts.ListPollVotes(ctx, testPollUID)
	require.NoError(t, err)
	require.Empty(t, votes)
	require.NoError(t, ts.DeleteMemo(ctx, &store.DeleteMemo{ID: memo.ID}))
	_, err = ts.EnsurePollBinding(ctx, testPollUID, other.ID, "hash-a")
	require.NoError(t, err, "the id is free once its memo is deleted")
}

func TestMemoReminders(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	defer ts.Close()
	user, err := createTestingHostUser(ctx, ts)
	require.NoError(t, err)
	memo, err := ts.CreateMemo(ctx, &store.Memo{UID: "due-memo", CreatorID: user.ID, Content: "due", Visibility: store.Private})
	require.NoError(t, err)

	due := int64(1_000)
	require.NoError(t, ts.SetMemoDueTime(ctx, memo.ID, &due))
	reminders, err := ts.ListDueMemoReminders(ctx, 999, 10)
	require.NoError(t, err)
	require.Empty(t, reminders, "not due yet")
	reminders, err = ts.ListDueMemoReminders(ctx, 1_000, 10)
	require.NoError(t, err)
	require.Len(t, reminders, 1)
	require.Equal(t, user.ID, reminders[0].CreatorID)

	require.NoError(t, ts.MarkMemoReminderFired(ctx, memo.ID, due))
	reminders, err = ts.ListDueMemoReminders(ctx, 2_000, 10)
	require.NoError(t, err)
	require.Empty(t, reminders, "fires once per due time")

	// Saving the same due time keeps it fired; a new due time arms it again.
	require.NoError(t, ts.SetMemoDueTime(ctx, memo.ID, &due))
	reminders, err = ts.ListDueMemoReminders(ctx, 2_000, 10)
	require.NoError(t, err)
	require.Empty(t, reminders)
	next := int64(1_500)
	require.NoError(t, ts.SetMemoDueTime(ctx, memo.ID, &next))
	reminders, err = ts.ListDueMemoReminders(ctx, 2_000, 10)
	require.NoError(t, err)
	require.Len(t, reminders, 1)

	// Marking a stale due time does not swallow the new one.
	require.NoError(t, ts.MarkMemoReminderFired(ctx, memo.ID, due))
	reminders, err = ts.ListDueMemoReminders(ctx, 2_000, 10)
	require.NoError(t, err)
	require.Len(t, reminders, 1)

	// Archived memos do not remind; clearing removes the reminder.
	archived := store.Archived
	require.NoError(t, ts.UpdateMemo(ctx, &store.UpdateMemo{ID: memo.ID, RowStatus: &archived}))
	reminders, err = ts.ListDueMemoReminders(ctx, 2_000, 10)
	require.NoError(t, err)
	require.Empty(t, reminders)
	require.NoError(t, ts.SetMemoDueTime(ctx, memo.ID, nil))
}
