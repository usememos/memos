// Package addon is the registry of optional features compiled into this
// binary, and the rules for their state.
//
// An addon is ordinary Go code in this repository that an admin can turn on
// or off at run time. Whether it is on is saved in the ADDONS instance
// setting. What the running process can serve is fixed when the binary is
// built: adding an addon, or changing one, means rebuilding the server and
// restarting it. There is no plugin loader.
//
// To add an addon: implement it, append its Descriptor to Registry, gate its
// API and UI on Enabled, then rebuild and restart the server.
package addon

import (
	"context"
	"time"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

// Identifiers of the addons this binary ships.
const (
	// PollsID is the polls addon: ```poll blocks in memos that readers vote on.
	PollsID = "polls"
	// RemindersID is the reminders addon: `!due(...)` tokens that deliver an
	// inbox notification when they come due.
	RemindersID = "reminders"
)

// Activation says when a change of an addon's saved state reaches the running
// process.
type Activation int

const (
	// Immediate addons read their saved state on every use, so a change
	// applies at once (background work within one check interval).
	Immediate Activation = iota
	// RestartToEnable addons start background work only when the server
	// starts: turning one off applies at once, turning it on after a restart.
	RestartToEnable
)

// Descriptor describes an addon compiled into this binary.
type Descriptor struct {
	ID          string
	Title       string
	Description string
	Category    string
	// ToggleNote tells an admin what turning the addon on or off does.
	ToggleNote string
	Activation Activation
}

// Registry lists the addons compiled into this binary, in display order.
var Registry = []Descriptor{
	{
		ID:          PollsID,
		Title:       "Polls",
		Description: "Adds a Poll item to the editor's insert menu. A poll is a ```poll block in the memo; anyone who can read the memo sees the results, and signed-in readers can vote.",
		Category:    "Content",
		ToggleNote:  "Turning polls off hides the Poll item and stops new votes at once. Poll blocks and every vote already cast are kept and their results stay readable; turning polls on again resumes voting.",
		Activation:  Immediate,
	},
	{
		ID:          RemindersID,
		Title:       "Reminders",
		Description: "Write !due(YYYY-MM-DD) or !due(YYYY-MM-DD:HH:MM) (UTC) in a memo and its author gets an inbox notification when it comes due. Due dates show as badges in memos.",
		Category:    "Notifications",
		ToggleNote:  "The reminder scheduler checks once a minute, so a change applies within a minute. Due dates are still recorded while reminders are off; reminders that came due while off are skipped, not delivered late.",
		Activation:  Immediate,
	},
}

// Lookup returns the descriptor of addon id, and whether this binary has it.
func Lookup(id string) (Descriptor, bool) {
	for _, descriptor := range Registry {
		if descriptor.ID == id {
			return descriptor, true
		}
	}
	return Descriptor{}, false
}

// Enabled reports whether addon id is compiled in and turned on.
func Enabled(ctx context.Context, s *store.Store, id string) (bool, error) {
	if _, ok := Lookup(id); !ok {
		return false, nil
	}
	return s.IsAddonEnabled(ctx, id)
}

// EnabledIDs lists the compiled-in addons that are turned on, in Registry order.
func EnabledIDs(setting *storepb.InstanceAddonsSetting) []string {
	ids := []string{}
	for _, descriptor := range Registry {
		if store.FindAddonState(setting, descriptor.ID).GetEnabled() {
			ids = append(ids, descriptor.ID)
		}
	}
	return ids
}

// Runtime records what the running process started with: its start time and
// which RestartToEnable addons were on then.
type Runtime struct {
	StartTime        time.Time
	enabledAtStartup map[string]bool
}

// NewRuntime snapshots the saved addon state when the server starts.
func NewRuntime(setting *storepb.InstanceAddonsSetting, startTime time.Time) *Runtime {
	runtime := &Runtime{StartTime: startTime, enabledAtStartup: map[string]bool{}}
	for _, id := range EnabledIDs(setting) {
		runtime.enabledAtStartup[id] = true
	}
	return runtime
}

// Status is an addon's saved and running state.
type Status struct {
	Descriptor Descriptor
	// CompiledIn is false for a saved addon this binary does not ship.
	CompiledIn bool
	// Enabled is the saved state.
	Enabled bool
	// Active says the addon serves in this process now.
	Active bool
	// RestartRequired says the saved state is not fully in effect until the
	// server restarts, or is rebuilt with the addon for one not compiled in.
	RestartRequired bool
	// UpdateTime is when Enabled last changed, or zero.
	UpdateTime time.Time
}

// Statuses lists every compiled-in addon, then every saved addon this binary
// does not ship.
func (r *Runtime) Statuses(setting *storepb.InstanceAddonsSetting) []Status {
	statuses := make([]Status, 0, len(Registry))
	for _, descriptor := range Registry {
		statuses = append(statuses, r.status(descriptor, true, store.FindAddonState(setting, descriptor.ID)))
	}
	for _, state := range setting.GetAddons() {
		if _, ok := Lookup(state.GetId()); ok {
			continue
		}
		statuses = append(statuses, r.status(Descriptor{ID: state.GetId(), Title: state.GetId()}, false, state))
	}
	return statuses
}

// StatusOf returns the status of one addon, and false when it is neither
// compiled in nor saved.
func (r *Runtime) StatusOf(setting *storepb.InstanceAddonsSetting, id string) (Status, bool) {
	for _, status := range r.Statuses(setting) {
		if status.Descriptor.ID == id {
			return status, true
		}
	}
	return Status{}, false
}

func (r *Runtime) status(descriptor Descriptor, compiledIn bool, state *storepb.InstanceAddonsSetting_AddonState) Status {
	status := Status{Descriptor: descriptor, CompiledIn: compiledIn, Enabled: state.GetEnabled()}
	if state.GetUpdateTime() > 0 {
		status.UpdateTime = time.Unix(state.GetUpdateTime(), 0)
	}
	switch {
	case !compiledIn:
		status.RestartRequired = status.Enabled
	case descriptor.Activation == RestartToEnable:
		status.Active = status.Enabled && r.enabledAtStartup[descriptor.ID]
		status.RestartRequired = status.Enabled && !status.Active
	default:
		status.Active = status.Enabled
	}
	return status
}
