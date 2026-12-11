package store

import (
	"context"
	"regexp"
	"time"

	"github.com/pkg/errors"
	"google.golang.org/protobuf/encoding/protojson"

	storepb "github.com/usememos/memos/proto/gen/store"
)

// addonWriteAttempts bounds how many times SetInstanceAddonEnabled retries a
// write that raced a concurrent change of the addons setting.
const addonWriteAttempts = 5

// addonIDPattern is the shape of a stable addon identifier.
var addonIDPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`)

var (
	// ErrInvalidAddonID is returned for an addon identifier that is not a
	// lowercase slug.
	ErrInvalidAddonID = errors.New("invalid addon id")
	// ErrAddonWriteConflict is returned when the addons setting kept changing
	// under a write.
	ErrAddonWriteConflict = errors.New("the addons setting changed concurrently; try again")
)

// GetInstanceAddonsSetting returns the saved addon states. It reads the
// database every time, so a change made through another replica applies at
// once. An instance that never saved one gets an empty setting: every addon off.
func (s *Store) GetInstanceAddonsSetting(ctx context.Context) (*storepb.InstanceAddonsSetting, error) {
	instanceSetting, err := s.GetUncachedInstanceSetting(ctx, &FindInstanceSetting{Name: storepb.InstanceSettingKey_ADDONS.String()})
	if err != nil {
		return nil, errors.Wrap(err, "failed to get instance addons setting")
	}
	if setting := instanceSetting.GetAddonsSetting(); setting != nil {
		return setting, nil
	}
	return &storepb.InstanceAddonsSetting{}, nil
}

// FindAddonState returns the saved state of addon id, or nil when it was never saved.
func FindAddonState(setting *storepb.InstanceAddonsSetting, id string) *storepb.InstanceAddonsSetting_AddonState {
	for _, state := range setting.GetAddons() {
		if state.GetId() == id {
			return state
		}
	}
	return nil
}

// IsAddonEnabled reports whether an admin turned addon id on.
func (s *Store) IsAddonEnabled(ctx context.Context, id string) (bool, error) {
	setting, err := s.GetInstanceAddonsSetting(ctx)
	if err != nil {
		return false, err
	}
	return FindAddonState(setting, id).GetEnabled(), nil
}

// SetInstanceAddonEnabled saves whether addon id is on and returns the whole
// saved setting. Saving the value already stored changes nothing, so
// update_time keeps the time of the last real change. Other addons' entries,
// including ones this binary does not know, are kept.
func (s *Store) SetInstanceAddonEnabled(ctx context.Context, id string, enabled bool) (*storepb.InstanceAddonsSetting, error) {
	if !addonIDPattern.MatchString(id) {
		return nil, errors.Wrapf(ErrInvalidAddonID, "%q", id)
	}
	name := storepb.InstanceSettingKey_ADDONS.String()
	for range addonWriteAttempts {
		list, err := s.driver.ListInstanceSettings(ctx, &FindInstanceSetting{Name: name})
		if err != nil {
			return nil, errors.Wrap(err, "failed to read addons setting")
		}
		current := &storepb.InstanceAddonsSetting{}
		oldValue := ""
		if len(list) > 0 {
			oldValue = list[0].Value
			if err := protojsonUnmarshaler.Unmarshal([]byte(oldValue), current); err != nil {
				return nil, errors.Wrap(err, "failed to parse stored addons setting")
			}
		}
		state := FindAddonState(current, id)
		if state != nil && state.Enabled == enabled {
			return current, nil
		}
		if state == nil {
			state = &storepb.InstanceAddonsSetting_AddonState{Id: id}
			current.Addons = append(current.Addons, state)
		}
		state.Enabled = enabled
		state.UpdateTime = time.Now().Unix()

		valueBytes, err := protojson.Marshal(current)
		if err != nil {
			return nil, errors.Wrap(err, "failed to marshal addons setting")
		}
		var written bool
		if len(list) == 0 {
			written, err = s.driver.CreateInstanceSettingIfNotExists(ctx, &InstanceSetting{Name: name, Value: string(valueBytes)})
		} else {
			written, err = s.driver.UpdateInstanceSettingIfUnchanged(ctx, name, oldValue, string(valueBytes))
		}
		if err != nil {
			return nil, errors.Wrap(err, "failed to write addons setting")
		}
		if written {
			s.instanceSettingCache.Delete(ctx, name)
			return current, nil
		}
	}
	return nil, ErrAddonWriteConflict
}
