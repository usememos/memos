package api

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/usememos/memos/core/addon"
	"github.com/usememos/memos/markdown"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

// InstanceAddonNamePrefix is the resource name prefix of an instance addon.
const InstanceAddonNamePrefix = "instance/addons/"

func (s *APIService) addonRuntime() *addon.Runtime {
	if s.Addons != nil {
		return s.Addons
	}
	return addon.NewRuntime(nil, time.Time{})
}

// ListInstanceAddons lists the addons with their saved and running state. Admin only.
func (s *APIService) ListInstanceAddons(ctx context.Context, _ *apipb.ListInstanceAddonsRequest) (*apipb.ListInstanceAddonsResponse, error) {
	if err := s.requireAdmin(ctx); err != nil {
		return nil, err
	}
	setting, err := s.Store.GetInstanceAddonsSetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get addons setting: %v", err)
	}
	runtime := s.addonRuntime()
	response := &apipb.ListInstanceAddonsResponse{Version: s.Profile.Version, Commit: s.Profile.Commit}
	if !runtime.StartTime.IsZero() {
		response.StartTime = timestamppb.New(runtime.StartTime)
	}
	for _, addonStatus := range runtime.Statuses(setting) {
		response.Addons = append(response.Addons, convertInstanceAddon(addonStatus))
	}
	return response, nil
}

// UpdateInstanceAddon turns an addon on or off. Admin only.
func (s *APIService) UpdateInstanceAddon(ctx context.Context, request *apipb.UpdateInstanceAddonRequest) (*apipb.InstanceAddon, error) {
	if err := s.requireAdmin(ctx); err != nil {
		return nil, err
	}
	if request.Addon == nil {
		return nil, status.Errorf(codes.InvalidArgument, "addon is required")
	}
	id, ok := strings.CutPrefix(request.Addon.Name, InstanceAddonNamePrefix)
	if !ok || id == "" || strings.Contains(id, "/") {
		return nil, status.Errorf(codes.InvalidArgument, "invalid addon name %q", request.Addon.Name)
	}
	if paths := request.GetUpdateMask().GetPaths(); len(paths) > 0 && !slices.Equal(paths, []string{"enabled"}) {
		return nil, status.Errorf(codes.InvalidArgument, "only enabled can be updated")
	}
	setting, err := s.Store.GetInstanceAddonsSetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get addons setting: %v", err)
	}
	if _, known := s.addonRuntime().StatusOf(setting, id); !known {
		return nil, status.Errorf(codes.NotFound, "addon %q is not in this build", id)
	}
	// Turning off a saved addon this build lacks is allowed, as cleanup; turning one on is not.
	if _, compiledIn := addon.Lookup(id); !compiledIn && request.Addon.Enabled {
		return nil, status.Errorf(codes.FailedPrecondition, "addon %q is not compiled into this build; rebuild the server with it and restart before turning it on", id)
	}

	setting, err = s.Store.SetInstanceAddonEnabled(ctx, id, request.Addon.Enabled)
	if err != nil {
		if errors.Is(err, store.ErrInvalidAddonID) {
			return nil, status.Error(codes.InvalidArgument, err.Error())
		}
		if errors.Is(err, store.ErrAddonWriteConflict) {
			return nil, status.Error(codes.Aborted, err.Error())
		}
		return nil, status.Errorf(codes.Internal, "failed to save addon: %v", err)
	}
	addonStatus, _ := s.addonRuntime().StatusOf(setting, id)
	slog.Info("instance addon changed", slog.String("addon", id), slog.Bool("enabled", request.Addon.Enabled))
	return convertInstanceAddon(addonStatus), nil
}

// enabledAddonIDs lists the addons that are compiled in and turned on.
func (s *APIService) enabledAddonIDs(ctx context.Context) ([]string, error) {
	setting, err := s.Store.GetInstanceAddonsSetting(ctx)
	if err != nil {
		return nil, err
	}
	return addon.EnabledIDs(setting), nil
}

func convertInstanceAddon(addonStatus addon.Status) *apipb.InstanceAddon {
	descriptor := addonStatus.Descriptor
	result := &apipb.InstanceAddon{
		Name:            InstanceAddonNamePrefix + descriptor.ID,
		Title:           descriptor.Title,
		Description:     descriptor.Description,
		Category:        descriptor.Category,
		Enabled:         addonStatus.Enabled,
		Active:          addonStatus.Active,
		RestartRequired: addonStatus.RestartRequired,
		CompiledIn:      addonStatus.CompiledIn,
		ToggleNote:      descriptor.ToggleNote,
		Activation:      apipb.InstanceAddon_IMMEDIATE,
	}
	if descriptor.Activation == addon.RestartToEnable {
		result.Activation = apipb.InstanceAddon_RESTART_TO_ENABLE
	}
	if !addonStatus.CompiledIn {
		result.Activation = apipb.InstanceAddon_ACTIVATION_UNSPECIFIED
		result.Description = "This addon is saved in the database, but the running binary does not include it. Rebuild the server with it and restart to use it."
	}
	if !addonStatus.UpdateTime.IsZero() {
		result.UpdateTime = timestamppb.New(addonStatus.UpdateTime)
	}
	return result
}

// recordMemoDueTimeBestEffort stores the `!due(...)` time of a memo's content
// for the reminder runner. Due times are recorded whether or not the reminders
// addon is on, so turning it on needs no rebuild of existing memos. A failure
// is logged: the memo is saved, and the next edit or payload rebuild repairs it.
func (s *APIService) recordMemoDueTimeBestEffort(ctx context.Context, memo *store.Memo) {
	if memo == nil {
		return
	}
	var dueTs *int64
	if due, ok := markdown.ExtractDueTime(memo.Content); ok {
		dueTs = &due
	}
	if err := s.Store.SetMemoDueTime(ctx, memo.ID, dueTs); err != nil {
		slog.Warn("failed to record memo due time", slog.Int("memoID", int(memo.ID)), slog.String("error", err.Error()))
	}
}
