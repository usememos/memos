package addon

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
)

func savedState(states ...*storepb.InstanceAddonsSetting_AddonState) *storepb.InstanceAddonsSetting {
	return &storepb.InstanceAddonsSetting{Addons: states}
}

func TestStatuses(t *testing.T) {
	t.Parallel()
	setting := savedState(
		&storepb.InstanceAddonsSetting_AddonState{Id: PollsID, Enabled: true, UpdateTime: 100},
		&storepb.InstanceAddonsSetting_AddonState{Id: "retired", Enabled: true},
	)
	runtime := NewRuntime(&storepb.InstanceAddonsSetting{}, time.Unix(0, 0))
	statuses := runtime.Statuses(setting)
	require.Len(t, statuses, len(Registry)+1)

	polls, ok := runtime.StatusOf(setting, PollsID)
	require.True(t, ok)
	require.True(t, polls.Enabled)
	require.True(t, polls.Active, "an immediate addon serves as soon as it is saved on")
	require.False(t, polls.RestartRequired)
	require.Equal(t, time.Unix(100, 0), polls.UpdateTime)

	reminders, ok := runtime.StatusOf(setting, RemindersID)
	require.True(t, ok)
	require.False(t, reminders.Enabled)
	require.False(t, reminders.Active)

	retired, ok := runtime.StatusOf(setting, "retired")
	require.True(t, ok)
	require.False(t, retired.CompiledIn)
	require.False(t, retired.Active, "a saved addon this build does not ship cannot serve")
	require.True(t, retired.RestartRequired)

	_, ok = runtime.StatusOf(setting, "unknown")
	require.False(t, ok)
}

func TestRestartToEnableStatus(t *testing.T) {
	t.Parallel()
	descriptor := Descriptor{ID: "worker", Activation: RestartToEnable}
	on := &storepb.InstanceAddonsSetting_AddonState{Id: "worker", Enabled: true}

	before := NewRuntime(savedState(), time.Now())
	status := before.status(descriptor, true, on)
	require.False(t, status.Active)
	require.True(t, status.RestartRequired, "turned on after startup")

	// NewRuntime only records Registry addons, so set the snapshot directly.
	after := &Runtime{enabledAtStartup: map[string]bool{"worker": true}}
	status = after.status(descriptor, true, on)
	require.True(t, status.Active)
	require.False(t, status.RestartRequired)

	status = after.status(descriptor, true, &storepb.InstanceAddonsSetting_AddonState{Id: "worker"})
	require.False(t, status.Active, "turning off applies at once")
	require.False(t, status.RestartRequired)
}

func TestEnabledIDs(t *testing.T) {
	t.Parallel()
	setting := savedState(
		&storepb.InstanceAddonsSetting_AddonState{Id: RemindersID, Enabled: true},
		&storepb.InstanceAddonsSetting_AddonState{Id: PollsID, Enabled: false},
		&storepb.InstanceAddonsSetting_AddonState{Id: "retired", Enabled: true},
	)
	require.Equal(t, []string{RemindersID}, EnabledIDs(setting))
}
