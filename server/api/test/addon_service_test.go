package test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/usememos/memos/core/addon"
	"github.com/usememos/memos/core/reminder"
	apipb "github.com/usememos/memos/proto/gen/api"
)

const apiTestPollID = "0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f"

func setAddonForTest(adminCtx context.Context, t *testing.T, ts *TestService, id string, enabled bool) *apipb.InstanceAddon {
	t.Helper()
	updated, err := ts.Service.UpdateInstanceAddon(adminCtx, &apipb.UpdateInstanceAddonRequest{
		Addon:      &apipb.InstanceAddon{Name: "instance/addons/" + id, Enabled: enabled},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"enabled"}},
	})
	require.NoError(t, err)
	return updated
}

func TestInstanceAddonsRequireAdmin(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	admin, err := ts.CreateHostUser(ctx, "addon-admin")
	require.NoError(t, err)
	user, err := ts.CreateRegularUser(ctx, "addon-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	request := &apipb.UpdateInstanceAddonRequest{Addon: &apipb.InstanceAddon{Name: "instance/addons/polls", Enabled: true}}

	_, err = ts.Service.ListInstanceAddons(ctx, &apipb.ListInstanceAddonsRequest{})
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	_, err = ts.Service.ListInstanceAddons(userCtx, &apipb.ListInstanceAddonsRequest{})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	_, err = ts.Service.UpdateInstanceAddon(userCtx, request)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	enabled, err := ts.Store.IsAddonEnabled(ctx, addon.PollsID)
	require.NoError(t, err)
	require.False(t, enabled, "a refused update saves nothing")

	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	listed, err := ts.Service.ListInstanceAddons(adminCtx, &apipb.ListInstanceAddonsRequest{})
	require.NoError(t, err)
	require.Len(t, listed.Addons, len(addon.Registry))
	require.Equal(t, "instance/addons/polls", listed.Addons[0].Name)
	require.False(t, listed.Addons[0].Enabled, "addons start off")
	require.True(t, listed.Addons[0].CompiledIn)
	require.Equal(t, ts.Profile.Version, listed.Version)
}

func TestUpdateInstanceAddon(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	admin, err := ts.CreateHostUser(ctx, "addon-toggle-admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)

	updated := setAddonForTest(adminCtx, t, ts, addon.RemindersID, true)
	require.True(t, updated.Enabled)
	require.True(t, updated.Active)
	require.False(t, updated.RestartRequired)
	require.NotNil(t, updated.UpdateTime)

	profile, err := ts.Service.GetInstanceProfile(ctx, &apipb.GetInstanceProfileRequest{})
	require.NoError(t, err)
	require.Equal(t, []string{addon.RemindersID}, profile.EnabledAddons, "anonymous callers see which addons are on")

	updated = setAddonForTest(adminCtx, t, ts, addon.RemindersID, false)
	require.False(t, updated.Enabled)
	require.False(t, updated.Active)

	for _, tc := range []struct {
		name    string
		request *apipb.UpdateInstanceAddonRequest
		code    codes.Code
	}{
		{name: "missing addon", request: &apipb.UpdateInstanceAddonRequest{}, code: codes.InvalidArgument},
		{name: "bad name", request: &apipb.UpdateInstanceAddonRequest{Addon: &apipb.InstanceAddon{Name: "polls"}}, code: codes.InvalidArgument},
		{name: "unknown addon", request: &apipb.UpdateInstanceAddonRequest{Addon: &apipb.InstanceAddon{Name: "instance/addons/nope", Enabled: true}}, code: codes.NotFound},
		{name: "other field", request: &apipb.UpdateInstanceAddonRequest{
			Addon:      &apipb.InstanceAddon{Name: "instance/addons/polls"},
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title"}},
		}, code: codes.InvalidArgument},
	} {
		_, err := ts.Service.UpdateInstanceAddon(adminCtx, tc.request)
		require.Equal(t, tc.code, status.Code(err), tc.name)
	}
}

func TestSavedAddonMissingFromBuild(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	admin, err := ts.CreateHostUser(ctx, "addon-retired-admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	// A newer build saved an addon this build does not ship.
	_, err = ts.Store.SetInstanceAddonEnabled(ctx, "retired", true)
	require.NoError(t, err)

	listed, err := ts.Service.ListInstanceAddons(adminCtx, &apipb.ListInstanceAddonsRequest{})
	require.NoError(t, err)
	retired := listed.Addons[len(listed.Addons)-1]
	require.Equal(t, "instance/addons/retired", retired.Name)
	require.False(t, retired.CompiledIn)
	require.False(t, retired.Active)
	require.True(t, retired.RestartRequired)

	profile, err := ts.Service.GetInstanceProfile(ctx, &apipb.GetInstanceProfileRequest{})
	require.NoError(t, err)
	require.Empty(t, profile.EnabledAddons, "an addon not in this build is never served")

	_, err = ts.Service.UpdateInstanceAddon(adminCtx, &apipb.UpdateInstanceAddonRequest{Addon: &apipb.InstanceAddon{Name: retired.Name, Enabled: true}})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	_, err = ts.Service.UpdateInstanceAddon(adminCtx, &apipb.UpdateInstanceAddonRequest{Addon: &apipb.InstanceAddon{Name: retired.Name, Enabled: false}})
	require.NoError(t, err, "turning it off is allowed as cleanup")
}

func pollContent(pollType string, options ...string) string {
	content := fmt.Sprintf("Team lunch\n\n```poll\nid: %s\nquestion: Where?\ntype: %s\noptions:\n", apiTestPollID, pollType)
	for _, option := range options {
		content += "  - " + option + "\n"
	}
	return content + "```\n"
}

func TestMemoPolls(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	admin, err := ts.CreateHostUser(ctx, "poll-admin")
	require.NoError(t, err)
	voter, err := ts.CreateRegularUser(ctx, "poll-voter")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	voterCtx := ts.CreateUserContext(ctx, voter.ID)
	// The poll's options as a client displays them.
	lunchOptions := []string{"Office", "Park", "Cafe"}

	memo, err := ts.Service.CreateMemo(adminCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: pollContent("single", "Office", "Park", "Cafe"), Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	pollName := memo.Name + "/polls/" + apiTestPollID

	// Off: results are readable, voting is refused.
	tally, err := ts.Service.GetMemoPoll(ctx, &apipb.GetMemoPollRequest{Name: pollName})
	require.NoError(t, err)
	require.Equal(t, []int32{0, 0, 0}, tally.OptionCounts)
	require.False(t, tally.CanVote)
	_, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{1}})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))

	setAddonForTest(adminCtx, t, ts, addon.PollsID, true)
	_, err = ts.Service.VoteMemoPoll(ctx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{1}})
	require.Equal(t, codes.Unauthenticated, status.Code(err), "anonymous readers cannot vote")

	tally, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{1}})
	require.NoError(t, err)
	require.Equal(t, []int32{0, 1, 0}, tally.OptionCounts)
	require.Equal(t, []int32{1}, tally.SelectedOptionIndexes)
	require.Equal(t, int32(1), tally.VoterCount)
	require.True(t, tally.CanVote)

	tally, err = ts.Service.VoteMemoPoll(adminCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{2}})
	require.NoError(t, err)
	require.Equal(t, []int32{0, 1, 1}, tally.OptionCounts)
	require.Equal(t, int32(2), tally.VoterCount)

	for _, tc := range []struct {
		name    string
		request *apipb.VoteMemoPollRequest
		code    codes.Code
	}{
		{name: "two options on a single-choice poll", request: &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{0, 1}}, code: codes.InvalidArgument},
		{name: "out of range", request: &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{3}}, code: codes.InvalidArgument},
		{name: "negative", request: &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{-1}}, code: codes.InvalidArgument},
		{name: "bad poll id", request: &apipb.VoteMemoPollRequest{Name: memo.Name + "/polls/nope", DisplayedType: "single", DisplayedOptions: lunchOptions}, code: codes.InvalidArgument},
		{name: "unknown poll", request: &apipb.VoteMemoPollRequest{Name: memo.Name + "/polls/0d1f6c2e-8a1b-4c3d-9e8f-000000000000", DisplayedType: "single", DisplayedOptions: lunchOptions}, code: codes.NotFound},
		{name: "unknown memo", request: &apipb.VoteMemoPollRequest{Name: "memos/missing/polls/" + apiTestPollID, DisplayedType: "single", DisplayedOptions: lunchOptions}, code: codes.NotFound},
	} {
		_, err := ts.Service.VoteMemoPoll(voterCtx, tc.request)
		require.Equal(t, tc.code, status.Code(err), tc.name)
	}

	// A vote on options the voter saw before an edit is refused: its index
	// would select a different option now.
	reordered := pollContent("single", "Cafe", "Office", "Park")
	_, err = ts.Service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Content: reordered},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	_, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{1}})
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "stale options")
	_, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "multiple", DisplayedOptions: []string{"Cafe", "Office", "Park"}, OptionIndexes: []int32{1}})
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "stale choice mode")
	tally, err = ts.Service.GetMemoPoll(voterCtx, &apipb.GetMemoPollRequest{Name: pollName})
	require.NoError(t, err)
	require.Equal(t, []int32{0, 0, 0}, tally.OptionCounts, "editing the options cleared the votes, and the stale vote added none")
	lunchOptions = []string{"Cafe", "Office", "Park"}
	_, err = ts.Service.VoteMemoPoll(adminCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{0}})
	require.NoError(t, err)
	tally, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions, OptionIndexes: []int32{2}})
	require.NoError(t, err)
	require.Equal(t, []int32{1, 0, 1}, tally.OptionCounts)

	// Withdrawing a vote.
	tally, err = ts.Service.VoteMemoPoll(voterCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "single", DisplayedOptions: lunchOptions})
	require.NoError(t, err)
	require.Equal(t, []int32{1, 0, 0}, tally.OptionCounts)
	require.Empty(t, tally.SelectedOptionIndexes)

	// Turning polls off keeps the votes.
	setAddonForTest(adminCtx, t, ts, addon.PollsID, false)
	tally, err = ts.Service.GetMemoPoll(voterCtx, &apipb.GetMemoPollRequest{Name: pollName})
	require.NoError(t, err)
	require.Equal(t, []int32{1, 0, 0}, tally.OptionCounts)
	require.False(t, tally.CanVote)

	// A copy of the block in another memo does not share the votes.
	copied, err := ts.Service.CreateMemo(adminCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: pollContent("single", "Office", "Park", "Cafe"), Visibility: apipb.Visibility_PUBLIC,
	}})
	require.NoError(t, err)
	_, err = ts.Service.GetMemoPoll(ctx, &apipb.GetMemoPollRequest{Name: copied.Name + "/polls/" + apiTestPollID})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
}

func TestMemoPollFollowsMemoVisibility(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	owner, err := ts.CreateHostUser(ctx, "poll-owner")
	require.NoError(t, err)
	other, err := ts.CreateRegularUser(ctx, "poll-outsider")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	setAddonForTest(ownerCtx, t, ts, addon.PollsID, true)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: pollContent("multiple", "A", "B"), Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	pollName := memo.Name + "/polls/" + apiTestPollID

	_, err = ts.Service.VoteMemoPoll(ts.CreateUserContext(ctx, other.ID), &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "multiple", DisplayedOptions: []string{"A", "B"}, OptionIndexes: []int32{0}})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	tally, err := ts.Service.VoteMemoPoll(ownerCtx, &apipb.VoteMemoPollRequest{Name: pollName, DisplayedType: "multiple", DisplayedOptions: []string{"A", "B"}, OptionIndexes: []int32{0, 1}})
	require.NoError(t, err, "a multiple-choice poll takes several options")
	require.Equal(t, []int32{1, 1}, tally.OptionCounts)
}

func TestMemoDueTimeAndReminderNotification(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	owner, err := ts.CreateHostUser(ctx, "reminder-owner")
	require.NoError(t, err)
	ownerCtx := ts.CreateUserContext(ctx, owner.ID)
	setAddonForTest(ownerCtx, t, ts, addon.RemindersID, true)

	due := time.Now().Add(time.Hour).UTC().Truncate(time.Minute)
	memo, err := ts.Service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{Memo: &apipb.Memo{
		Content: "Renew passport !due(" + due.Format("2006-01-02:15:04") + ")", Visibility: apipb.Visibility_PRIVATE,
	}})
	require.NoError(t, err)
	require.NotNil(t, memo.DueTime)
	require.Equal(t, due.Unix(), memo.DueTime.AsTime().Unix())

	runner := &reminder.Runner{Store: ts.Store, Interval: time.Minute, Now: func() time.Time { return due }}
	require.NoError(t, runner.RunOnce(ctx))

	notifications, err := ts.Service.ListUserNotifications(ownerCtx, &apipb.ListUserNotificationsRequest{Parent: fmt.Sprintf("users/%s", owner.Username)})
	require.NoError(t, err)
	var found *apipb.UserNotification
	for _, notification := range notifications.Notifications {
		if notification.Type == apipb.UserNotification_REMINDER {
			found = notification
		}
	}
	require.NotNil(t, found)
	require.Equal(t, memo.Name, found.GetReminder().GetMemo())
	require.Equal(t, due.Unix(), found.GetReminder().GetDueTime().AsTime().Unix())
	require.Contains(t, found.GetReminder().GetMemoSnippet(), "Renew passport")

	// Removing the token clears the due time.
	updated, err := ts.Service.UpdateMemo(ownerCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Content: "Renewed"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	require.Nil(t, updated.DueTime)
	pending, err := ts.Store.ListDueMemoReminders(ctx, due.Add(time.Hour).Unix(), 10)
	require.NoError(t, err)
	require.Empty(t, pending)
}
