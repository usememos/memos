package test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestInferredUpdateMask covers updates sent without an update mask, as the MCP
// tools allow. The gateway then infers the mask from the body and names the
// fields inside a nested message, such as location.latitude. A client can also
// name those paths itself without sending the message or the icon they name.
func TestInferredUpdateMask(t *testing.T) {
	inst := bootInstance(t.Context(), t, instanceOptions{instanceURL: "http://127.0.0.1"})
	inst.createAdmin(t)
	token := inst.signIn(t)
	send := func(t *testing.T, method, path string, body any) map[string]any {
		t.Helper()
		status, payload := inst.do(t, method, path, token, body)
		require.Equal(t, http.StatusOK, status, "%s", payload)
		response := map[string]any{}
		require.NoError(t, json.Unmarshal(payload, &response))
		return response
	}
	reject := func(t *testing.T, resource, mask string, body any) {
		t.Helper()
		before := send(t, http.MethodGet, resource, nil)
		status, payload := inst.do(t, http.MethodPatch, resource+mask, token, body)
		require.Equal(t, http.StatusBadRequest, status, "%s", payload)
		require.Equal(t, before, send(t, http.MethodGet, resource, nil))
	}
	resourcePath := func(resource map[string]any) string {
		name, ok := resource["name"].(string)
		require.True(t, ok)
		return "/api/" + name
	}

	t.Run("memo location", func(t *testing.T) {
		memo := resourcePath(send(t, http.MethodPost, "/api/memos", map[string]any{"content": "trip #travel"}))
		location := map[string]any{"placeholder": "Office", "latitude": 52.52, "longitude": 13.405}
		updated := send(t, http.MethodPatch, memo, map[string]any{"location": location})
		require.Equal(t, location, updated["location"])
		require.Equal(t, []any{"travel"}, updated["tags"])

		updated = send(t, http.MethodPatch, memo, map[string]any{"content": "trip #work", "location": map[string]any{"placeholder": "Home"}})
		require.Equal(t, map[string]any{"placeholder": "Home", "latitude": 52.52, "longitude": 13.405}, updated["location"])
		require.Equal(t, "trip #work", updated["content"])
		require.Equal(t, []any{"work"}, updated["tags"])

		reject(t, memo, "", map[string]any{"location": map[string]any{"latitude": 91}})
		reject(t, memo, "?updateMask=location.latitude", map[string]any{"content": "trip"})

		require.NotContains(t, send(t, http.MethodPatch, memo, map[string]any{"location": nil}), "location")
	})

	t.Run("memo without a location", func(t *testing.T) {
		create := func(t *testing.T) string {
			return resourcePath(send(t, http.MethodPost, "/api/memos", map[string]any{"content": "trip"}))
		}
		memo := create(t)
		for _, location := range []map[string]any{
			{"placeholder": "Home"},
			{"latitude": 52.52},
			{"placeholder": "Home", "longitude": 13.405},
		} {
			reject(t, memo, "", map[string]any{"content": "home", "location": location})
		}
		// The gateway names a coordinate that is sent as 0.
		for _, location := range []map[string]any{
			{"latitude": 0.0, "longitude": 32.58},
			{"latitude": 51.48, "longitude": 0.0},
			{"latitude": 0.0, "longitude": 0.0},
		} {
			updated := send(t, http.MethodPatch, create(t), map[string]any{"location": location})
			location["placeholder"] = ""
			require.Equal(t, location, updated["location"])
		}
	})

	t.Run("user settings", func(t *testing.T) {
		const settings = "/api/users/" + testAdminUsername + "/settings/"
		const general = settings + "GENERAL"
		patch := func(mask string, fields map[string]any) map[string]any {
			t.Helper()
			updated := send(t, http.MethodPatch, general+mask, map[string]any{"generalSetting": fields})
			prefs, ok := updated["generalSetting"].(map[string]any)
			require.True(t, ok)
			return prefs
		}
		prefs := patch("", map[string]any{"locale": "fr", "memoVisibility": "PROTECTED", "saveMediaMetadata": true})
		require.Equal(t, "fr", prefs["locale"])
		require.Equal(t, "PROTECTED", prefs["memoVisibility"])
		require.Equal(t, true, prefs["saveMediaMetadata"])

		prefs = patch("?updateMask=locale", map[string]any{"locale": "ja", "memoVisibility": "PUBLIC"})
		require.Equal(t, "ja", prefs["locale"])
		require.Equal(t, "PROTECTED", prefs["memoVisibility"])
		prefs = patch("?updateMask=general_setting.save_media_metadata", map[string]any{"saveMediaMetadata": false})
		require.Equal(t, false, prefs["saveMediaMetadata"])
		require.Equal(t, "ja", prefs["locale"])
		reject(t, general, "?updateMask=locale,tags_setting.theme", map[string]any{"generalSetting": map[string]any{"locale": "de"}})

		tags := map[string]any{"tags": map[string]any{"work": map[string]any{"blurContent": true}}}
		updated := send(t, http.MethodPatch, settings+"TAGS", map[string]any{"tagsSetting": tags})
		require.Equal(t, tags, updated["tagsSetting"])
		editor := map[string]any{"sourceMode": true}
		updated = send(t, http.MethodPatch, settings+"EDITOR", map[string]any{"editorSetting": editor})
		require.Equal(t, editor, updated["editorSetting"])
	})

	t.Run("instance setting", func(t *testing.T) {
		const setting = "/api/instance/settings/GENERAL"
		profile := map[string]any{"title": "Lab", "description": "Notes", "logoUrl": ""}
		send(t, http.MethodPatch, setting, map[string]any{"generalSetting": map[string]any{"customProfile": profile, "weekStartDayOffset": 1}})

		// A body names what it changes; the rest of the setting is kept.
		updated := send(t, http.MethodPatch, setting, map[string]any{"generalSetting": map[string]any{"disallowUserRegistration": true}})
		general, ok := updated["generalSetting"].(map[string]any)
		require.True(t, ok)
		require.Equal(t, true, general["disallowUserRegistration"])
		require.Equal(t, profile, general["customProfile"])
		require.EqualValues(t, 1, general["weekStartDayOffset"])

		updated = send(t, http.MethodPatch, setting, map[string]any{
			"generalSetting": map[string]any{"customProfile": map[string]any{"title": "Renamed"}, "disallowUserRegistration": false},
		})
		general, ok = updated["generalSetting"].(map[string]any)
		require.True(t, ok)
		require.Equal(t, false, general["disallowUserRegistration"])
		require.Equal(t, map[string]any{"title": "Renamed", "description": "Notes", "logoUrl": ""}, general["customProfile"])
		require.EqualValues(t, 1, general["weekStartDayOffset"])

		// An explicit mask wins over the body: a field it does not name is not written.
		updated = send(t, http.MethodPatch, setting+"?updateMask=general_setting.week_start_day_offset", map[string]any{
			"generalSetting": map[string]any{"weekStartDayOffset": 6, "disallowUserRegistration": true},
		})
		general, ok = updated["generalSetting"].(map[string]any)
		require.True(t, ok)
		require.EqualValues(t, 6, general["weekStartDayOffset"])
		require.Equal(t, false, general["disallowUserRegistration"])

		reject(t, setting, "?updateMask=week_start_day_offset", map[string]any{"generalSetting": map[string]any{"weekStartDayOffset": 2}})
		reject(t, setting, "?updateMask=general_setting.bogus", map[string]any{"generalSetting": map[string]any{"weekStartDayOffset": 2}})
		for _, mask := range []string{"?updateMask=", "?update_mask="} {
			reject(t, setting, mask, map[string]any{"generalSetting": map[string]any{"disallowUserRegistration": true}})
		}

		updated = send(t, http.MethodPatch, setting+"?updateMask=general_setting", map[string]any{
			"generalSetting": map[string]any{"disallowUserRegistration": true},
		})
		general, ok = updated["generalSetting"].(map[string]any)
		require.True(t, ok)
		require.Equal(t, true, general["disallowUserRegistration"])
		require.Zero(t, general["weekStartDayOffset"])
	})

	for name, create := range map[string]func(t *testing.T) string{
		"space icon": func(t *testing.T) string {
			return resourcePath(send(t, http.MethodPost, "/api/spaces", map[string]any{"title": "Team"}))
		},
		"memo view icon": func(t *testing.T) string {
			return resourcePath(send(t, http.MethodPost, "/api/users/"+testAdminUsername+"/views", map[string]any{"title": "Pinned", "filter": "pinned"}))
		},
	} {
		t.Run(name, func(t *testing.T) {
			resource := create(t)
			for _, icon := range []map[string]any{{"emoji": "🌿"}, {"lucide": "leaf"}} {
				require.Equal(t, icon, send(t, http.MethodPatch, resource, map[string]any{"icon": icon})["icon"])
				reject(t, resource, "?updateMask=title,icon.emoji", map[string]any{"title": "Renamed"})
				reject(t, resource, "?updateMask=title,icon.lucide", map[string]any{"title": "Renamed"})
			}
			reject(t, resource, "?updateMask=icon.emoji", map[string]any{"icon": map[string]any{"lucide": "star"}})
			reject(t, resource, "?updateMask=icon.lucide", map[string]any{"icon": map[string]any{"emoji": "🌿"}})
			require.NotContains(t, send(t, http.MethodPatch, resource, map[string]any{"icon": nil}), "icon")
		})
	}
}
